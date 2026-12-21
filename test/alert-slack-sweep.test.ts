// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import type { JobResult } from '@/lib/ingestion/job-runs';
import { seedUserSql } from './helpers/seed';

const notifyAlertSlackMock = vi.fn();
vi.mock('@/lib/alerts/notify-slack', () => ({ notifyAlertSlack: notifyAlertSlackMock }));
const notifyAlertTeamsMock = vi.fn();
vi.mock('@/lib/alerts/notify-teams', () => ({ notifyAlertTeams: notifyAlertTeamsMock }));

let sql: TestSql;
let cleanup: () => Promise<void>;
let runAlertSlackSweepJob: typeof import('@/lib/alerts/slack-sweep').runAlertSlackSweepJob;

beforeAll(async () => {
  const testDb = await createTestDatabase();
  sql = testDb.sql;
  cleanup = testDb.cleanup;
  await seedUserSql(sql, 'user-1');
  const mod = await import('@/lib/alerts/slack-sweep');
  runAlertSlackSweepJob = mod.runAlertSlackSweepJob;
});

afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`DELETE FROM alerts; DELETE FROM config WHERE key LIKE 'alerts%sweep_%';`);
  notifyAlertSlackMock.mockReset();
  notifyAlertSlackMock.mockResolvedValue(null);
  notifyAlertTeamsMock.mockReset();
  notifyAlertTeamsMock.mockResolvedValue(null);
});

async function seedAlert(
  id: string,
  severity: string,
  generatedAt: number,
  userId: string | null = 'user-1',
  rawEvidence: string | null = null,
) {
  await sql.run(
    `INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, raw_evidence, status, generated_at)
     VALUES (?, ?, 'anomaly', ?, ?, 'explanation', ?, 'open', ?)`,
    [id, userId, severity, `title-${id}`, rawEvidence, generatedAt],
  );
}

async function readConfigValue(key: string): Promise<string | undefined> {
  const row = await sql.get<{ value: string }>('SELECT value FROM config WHERE key = ?', [key]);
  return row?.value;
}

const NOW = 2_000_000;

describe('through the scheduler', () => {
  it('a failure stays on show between sweeps, two in a row count as two, and a good sweep clears it', async () => {
    const { runJob, JOB_SKIPPED } = await import('@/lib/ingestion/job-runs');
    const cycle = (at: number) => runJob('alerts_slack_sweep', 'Alerts', async (): Promise<JobResult> => { if ((await runAlertSlackSweepJob(at)).skipped) return JOB_SKIPPED as JobResult; });
    const failures = async () => Number((await sql.get<{ n: number }>(`SELECT consecutive_failures AS n FROM job_runs WHERE job_name = 'alerts_slack_sweep'`))!.n);
    await cycle(NOW);
    await seedAlert('f', 'high', NOW + 10);
    notifyAlertTeamsMock.mockResolvedValue('down');
    await cycle(NOW + 3601); await cycle(NOW + 3661); await cycle(NOW + 3721);
    expect(await failures()).toBe(1);
    await cycle(NOW + 7202);
    expect(await failures()).toBe(2);
    notifyAlertTeamsMock.mockResolvedValue(null);
    await cycle(NOW + 10803);
    expect(await failures()).toBe(0);
  });

  it('sends an alert raised a moment before the sweep', async () => {
    const real = Math.floor(Date.now() / 1000);
    await sql.run(`INSERT INTO config (key, value) VALUES ('alerts_slack_sweep_cursor', ?)`, [String(real - 60)]);
    await seedAlert('just-now', 'high', Math.floor(Date.now() / 1000));
    expect((await runAlertSlackSweepJob()).swept).toBe(1);
  });
});

describe('runAlertSlackSweepJob', () => {
  it('bootstraps the cursor to now on first run without notifying or backfilling', async () => {
    await seedAlert('old-critical', 'critical', NOW - 1000);
    const result = await runAlertSlackSweepJob(NOW);
    expect(result.swept).toBe(0);
    expect(notifyAlertSlackMock).not.toHaveBeenCalled();
  });

  it('notifies for high/critical alerts generated after the cursor', async () => {
    await runAlertSlackSweepJob(NOW); // bootstrap
    await seedAlert('new-high', 'high', NOW + 10);
    await seedAlert('new-critical', 'critical', NOW + 20);
    await seedAlert('new-medium', 'medium', NOW + 15);

    const result = await runAlertSlackSweepJob(NOW + 3601); // past the 1h cadence gate
    expect(result.swept).toBe(2);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(2);
    const notifiedIds = notifyAlertSlackMock.mock.calls.map(c => c[0].id);
    expect(notifiedIds.sort()).toEqual(['new-critical', 'new-high']);
  });

  it('does not re-notify the same alert on a second sweep', async () => {
    await runAlertSlackSweepJob(NOW);
    await seedAlert('once-only', 'high', NOW + 10);
    await runAlertSlackSweepJob(NOW + 3601);
    notifyAlertSlackMock.mockClear();

    const result = await runAlertSlackSweepJob(NOW + 7202);
    expect(result.swept).toBe(0);
    expect(notifyAlertSlackMock).not.toHaveBeenCalled();
  });

  it('respects the one-hour cadence gate — a second call within the hour is a no-op', async () => {
    await runAlertSlackSweepJob(NOW);
    await seedAlert('too-soon', 'critical', NOW + 10);

    const result = await runAlertSlackSweepJob(NOW + 60); // only 1 minute later
    expect(result.swept).toBe(0);
    expect(notifyAlertSlackMock).not.toHaveBeenCalled();
  });

  it('caps a single sweep at 50 rows and drains the remainder on a later sweep', async () => {
    await runAlertSlackSweepJob(NOW); // bootstrap
    const total = 55;
    for (let i = 0; i < total; i++) {
      await seedAlert(`batch-${i}`, 'high', NOW + 10 + i);
    }

    const result = await runAlertSlackSweepJob(NOW + 3601); // past the 1h cadence gate
    expect(result.swept).toBe(50);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(50);

    // Cursor advances past the 50th examined row (ordered ascending, so
    // that's batch-49), not the last qualifying alert overall (batch-54) —
    // the remainder resumes correctly on a later sweep.
    expect(await readConfigValue('alerts_slack_sweep_cursor')).toBe(`${NOW + 10 + 49}|batch-49`);

    notifyAlertSlackMock.mockClear();
    const result2 = await runAlertSlackSweepJob(NOW + 7202); // another hour later
    expect(result2.swept).toBe(5);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(5);
    const notifiedIds = notifyAlertSlackMock.mock.calls.map(c => c[0].id).sort();
    expect(notifiedIds).toEqual(['batch-50', 'batch-51', 'batch-52', 'batch-53', 'batch-54']);
  });

  it('never forwards raw_evidence to notifyAlertSlack, even when the DB row has real evidence data', async () => {
    await runAlertSlackSweepJob(NOW); // bootstrap
    await seedAlert('with-evidence', 'critical', NOW + 10, 'user-1', JSON.stringify({ pii_type: 'ssn', snippet: 'sensitive' }));

    await runAlertSlackSweepJob(NOW + 3601);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(1);
    expect(notifyAlertSlackMock.mock.calls[0][0].raw_evidence).toBeNull();
  });

  it('advances the cursor past a qualifying alert even while alertsSlackEnabled is unset/false', async () => {
    await runAlertSlackSweepJob(NOW); // bootstrap
    await seedAlert('flag-off', 'high', NOW + 10);

    // alertsSlackEnabled is left unset in config — notifyAlertSlack is fully
    // mocked here, so this proves the cursor movement independent of the
    // flag directly from the config table, not merely that the (always
    // permissive) mock was invoked.
    await runAlertSlackSweepJob(NOW + 3601);

    const cursor = await readConfigValue('alerts_slack_sweep_cursor');
    expect(cursor).toBeDefined();
    expect(cursor).toBe(`${NOW + 10}|flag-off`);
  });

  it('sends every alert when more than the cap share one second', async () => {
    await runAlertSlackSweepJob(NOW);
    for (let i = 0; i < 60; i++) await seedAlert(`same-${i}`, 'high', NOW + 10);
    expect((await runAlertSlackSweepJob(NOW + 3601)).swept).toBe(50);
    expect((await runAlertSlackSweepJob(NOW + 7202)).swept).toBe(10);
    expect(new Set(notifyAlertSlackMock.mock.calls.map(c => c[0].id)).size).toBe(60);
  });

  it('leaves the second still in progress for the next sweep', async () => {
    await runAlertSlackSweepJob(NOW);
    await seedAlert('b-now', 'high', NOW + 3601);
    expect((await runAlertSlackSweepJob(NOW + 3601)).swept).toBe(0);
    await seedAlert('a-now', 'high', NOW + 3601);
    expect((await runAlertSlackSweepJob(NOW + 7202)).swept).toBe(2);
  });

  it('carries on from a cursor saved before 1.8.0', async () => {
    await sql.run(`INSERT INTO config (key, value) VALUES ('alerts_slack_sweep_cursor', ?)`, [String(NOW)]);
    await seedAlert('old-style', 'high', NOW);
    expect((await runAlertSlackSweepJob(NOW + 3601)).swept).toBe(1);
  });

  it('reports a failed post and tries it again on that channel only, three times at most', async () => {
    await runAlertSlackSweepJob(NOW);
    await seedAlert('down', 'high', NOW + 10);
    notifyAlertTeamsMock.mockResolvedValue('webhook responded 404');
    await expect(runAlertSlackSweepJob(NOW + 3601)).rejects.toThrow('1 alert post failed (Teams: webhook responded 404). 1 will be tried again.');
    await expect(runAlertSlackSweepJob(NOW + 7202)).rejects.toThrow('1 will be tried again');
    await expect(runAlertSlackSweepJob(NOW + 10803)).rejects.toThrow('0 will be tried again; 1 given up.');
    expect(await runAlertSlackSweepJob(NOW + 14404)).toEqual({ swept: 0 });
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(1);
    expect(notifyAlertTeamsMock).toHaveBeenCalledTimes(3);
  });

  it('keeps its place when it is cut short: nothing sent twice, nothing failed forgotten', async () => {
    await runAlertSlackSweepJob(NOW);
    await seedAlert('old', 'high', NOW + 5);
    notifyAlertTeamsMock.mockResolvedValueOnce('down');
    await expect(runAlertSlackSweepJob(NOW + 3601)).rejects.toThrow();
    await seedAlert('n1', 'high', NOW + 4000);
    await seedAlert('n2', 'high', NOW + 4001);
    notifyAlertTeamsMock.mockReset();
    // The retry goes through, n1 fails, and the sweep dies on n2.
    notifyAlertTeamsMock.mockResolvedValueOnce(null).mockResolvedValueOnce('down').mockRejectedValueOnce(new Error('the hub stopped'));
    await expect(runAlertSlackSweepJob(NOW + 7202)).rejects.toThrow('the hub stopped');
    notifyAlertTeamsMock.mockReset();
    notifyAlertTeamsMock.mockResolvedValue(null);
    await runAlertSlackSweepJob(NOW + 10803);
    expect(notifyAlertTeamsMock.mock.calls.map(c => c[0].id)).toEqual(['n1']);
  });

  it('says how many it kept when more fail than it can hold', async () => {
    await runAlertSlackSweepJob(NOW);
    for (let i = 0; i < 120; i++) await seedAlert(`m-${String(i).padStart(3, '0')}`, 'high', NOW + 10 + i);
    notifyAlertSlackMock.mockResolvedValue('down'); notifyAlertTeamsMock.mockResolvedValue('down');
    let said = '';
    for (let h = 1; h <= 3; h++) await runAlertSlackSweepJob(NOW + 3601 * h).catch((e: Error) => { said = e.message; });
    const kept = JSON.parse((await readConfigValue('alerts_sweep_retry'))!) as unknown[];
    expect(kept.length).toBeLessThanOrEqual(200);
    expect(said).toContain(`${kept.length} will be tried again; `);
  }, 120_000);

  it('stops posting to a channel that is down, and sends what it missed once it is back', async () => {
    await runAlertSlackSweepJob(NOW);
    for (let i = 0; i < 10; i++) await seedAlert(`q-${i}`, 'high', NOW + 10 + i);
    notifyAlertTeamsMock.mockResolvedValue('timed out');
    await expect(runAlertSlackSweepJob(NOW + 3601)).rejects.toThrow('10 will be tried again');
    expect(notifyAlertTeamsMock).toHaveBeenCalledTimes(3);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(10);
    notifyAlertTeamsMock.mockReset();
    notifyAlertTeamsMock.mockResolvedValue(null);
    await runAlertSlackSweepJob(NOW + 7202);
    expect(new Set(notifyAlertTeamsMock.mock.calls.map(c => c[0].id)).size).toBe(10);
    expect(notifyAlertTeamsMock.mock.calls.every(c => c[0].raw_evidence === null)).toBe(true);
    expect(notifyAlertSlackMock).toHaveBeenCalledTimes(10);
  });
});
