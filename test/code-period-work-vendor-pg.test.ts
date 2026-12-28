// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse's period panel reads the same rows as the other readers:
// once Codex data exists, All is the all-tools row of code_metrics_vendor
// (Claude Code plus Codex), never code_metrics. With no Codex data, or with
// OpenAI hidden (the route asks for Claude), the panel still has figures.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import type { TestSql } from './helpers/sql';
import { createTestDatabase } from './helpers/db';

let sql: TestSql;
let cleanup: () => Promise<void>;
let buildCodePeriodWork: typeof import('@/lib/pulse/code/period-work').buildCodePeriodWork;
const DEPT = 'Engineering';
const NOW = Math.floor(Date.now() / 1000);

function mondayOf(ts: number): number {
  const d = new Date(ts * 1000);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  return midnight - ((d.getUTCDay() + 6) % 7) * 86400;
}
const WEEK_START = mondayOf(NOW);

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  ({ buildCodePeriodWork } = await import('@/lib/pulse/code/period-work'));
});
afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`DELETE FROM code_metrics; DELETE FROM code_metrics_vendor; DELETE FROM cowork_messages;`);
  // code_metrics: Claude Code alone, as before Codex arrived.
  await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, granularity, period_start, period_end, session_count, commit_count,
      pr_count, active_time_user_s, active_time_cli_s, spend_usd, computed_at)
    VALUES ('function', ?, 'week', ?, ?, 5, 4, 1, 3600, 1800, 10, ?)`, [DEPT, WEEK_START, NOW, NOW]);
});

async function seedCodex() {
  await sql.run(`INSERT INTO cowork_messages (id, user_id, session_id, message_type, surface, source, occurred_at, ingested_at)
    VALUES ('cx-1', NULL, 'codex:s', 'code_user_message', 'code', 'codex', ?, ?)`, [NOW, NOW]);
  const row = (vendor: string, sessions: number, commits: number, spend: number, userS: number, cliS: number) => sql.run(
    `INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, granularity, period_start, period_end, session_count,
       commit_count, pr_count, active_time_user_s, active_time_cli_s, spend_usd, computed_at)
     VALUES (?, 'function', ?, 'week', ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    [vendor, DEPT, WEEK_START, NOW, sessions, commits, userS, cliS, spend, NOW]);
  await row('claude', 5, 4, 10, 3600, 1800);
  await row('openai', 3, 2, 6, 0, 0);
  await row('all', 8, 6, 16, 3600, 1800);
}

const build = (vendor: 'all' | 'claude' | 'openai') =>
  buildCodePeriodWork({ scopeType: 'function', scopeId: DEPT, period: 'week', vendor, nowS: NOW });

describe('buildCodePeriodWork by vendor', () => {
  it('All is Claude Code plus Codex for sessions, commits and spend', async () => {
    await seedCodex();
    const [all, claude, codex] = await Promise.all([build('all'), build('claude'), build('openai')]);
    expect(claude.sessions.now).toBe(5);
    expect(codex.sessions.now).toBe(3);
    expect(all.sessions.now).toBe(claude.sessions.now + codex.sessions.now);
    expect(all.commits.now).toBe(claude.commits.now + codex.commits.now);
    expect(all.spendUsd.now).toBe(claude.spendUsd.now + codex.spendUsd.now);
  });

  it('reads code_metrics before Codex data exists, so a Claude view (OpenAI hidden) is not blank', async () => {
    const claude = await build('claude');
    expect(claude.sessions.now).toBe(5);
    expect(claude.commits.now).toBe(4);
  });

  it('engaged time counts the person and the CLI, in the total and the trend', async () => {
    const w = await build('all');
    expect(w.engagedSecs.now).toBe(5400);
    expect(w.trend.engagedSecs).toEqual([5400]);
  });

  it('the quarter is the 13 completed weeks: this week is left out, last week is in', async () => {
    await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, granularity, period_start, period_end, session_count, commit_count,
        pr_count, active_time_user_s, active_time_cli_s, spend_usd, computed_at)
      VALUES ('function', ?, 'week', ?, ?, 7, 0, 0, 0, 0, 0, ?)`, [DEPT, WEEK_START - 7 * 86400, WEEK_START, NOW]);
    const q = await buildCodePeriodWork({ scopeType: 'function', scopeId: DEPT, period: 'quarter', vendor: 'claude', nowS: NOW });
    expect(q.label).toBe('Last quarter');
    expect(q.sessions.now).toBe(7);
    expect(q.trend.sessions).toHaveLength(13);
    expect(q.trend.sessions[12]).toBe(7);
  });
});

describe('a period still running, against the same point of the one before', () => {
  const HOUR = 3600;
  const WEEK = 7 * 86400;
  // Wednesday noon, two and a half days into a week.
  const wednesday = WEEK_START + 2 * 86400 + 12 * HOUR;
  const at = (nowS: number, period: 'week' | 'month') =>
    buildCodePeriodWork({ scopeType: 'user', scopeId: 'u1', period, vendor: 'claude', nowS });
  const session = (id: string, lastAt: number, commits: number) => sql.run(
    `INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, commit_count, input_tokens, models_json, computed_at) VALUES (?, 'u1', ?, ?, ?, 1000000, ?, ?)`,
    [id, lastAt - 60, lastAt, commits, JSON.stringify({ 'claude-haiku-4-5': { input: 1_000_000, output: 0, cache_creation: 0, cache_read: 0 } }), NOW]);
  const week = (start: number, sessions: number, end = start + WEEK) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, granularity, period_start, period_end, session_count, commit_count, spend_usd, computed_at)
     VALUES ('user', 'u1', 'week', ?, ?, ?, ?, ?, ?)`, [start, end, sessions, sessions, sessions, NOW]);

  beforeEach(async () => {
    await sql.exec('DELETE FROM code_session_stats; DELETE FROM code_otel_metrics; DELETE FROM code_metrics;');
    await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@test.local') ON CONFLICT DO NOTHING`);
  });

  it('this week is set against last week as far as the same hour', async () => {
    await session('tue', WEEK_START - WEEK + 86400, 1); // last Tuesday
    await session('fri', WEEK_START - WEEK + 4 * 86400, 5); // last Friday, after the same point
    await sql.run(`INSERT INTO code_otel_metrics (id, metric_name, type, value, user_id, occurred_at) VALUES ('o1', 'claude_code.lines_of_code.count', 'added', 40, 'u1', ?), ('o2', 'claude_code.lines_of_code.count', 'added', 60, 'u1', ?)`,
      [WEEK_START - WEEK + 86400, WEEK_START - WEEK + 4 * 86400]);
    await week(WEEK_START - WEEK, 2);
    await week(WEEK_START, 3, wednesday);
    const w = await at(wednesday, 'week');
    expect(w.sessions).toEqual({ now: 3, before: 1 });
    expect(w.commits.before).toBe(1);
    expect(w.linesAdded.before).toBe(40);
    expect(w.spendUsd.before).toBeCloseTo(1, 6);
    expect(w.against).toBe('the same point last week');
  });

  it('the 4 weeks before count their last week in part and the rest whole', async () => {
    await session('early', WEEK_START - 4 * WEEK + 3600, 1);
    await session('late', WEEK_START - 4 * WEEK + 5 * 86400, 1); // after the same point
    for (const back of [1, 2, 3, 4, 5, 6, 7]) await week(WEEK_START - back * WEEK, 2);
    await week(WEEK_START, 1, wednesday);
    const w = await at(wednesday, 'month');
    expect(w.label).toBe('Last 4 weeks');
    expect(w.sessions.now).toBe(7); // this week 1, three weeks of 2
    expect(w.sessions.before).toBe(7); // 1 before the same point, then three whole weeks of 2
  });

  const call = (id: string, session: string, at: number) => sql.run(
    `INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, output_tokens, commit_count, occurred_at) VALUES (?, 'u1', ?, 'claude-haiku-4-5', 1000000, 0, 1, ?)`, [id, session, at]);
  const LAST = WEEK_START - WEEK;

  it('counts a Claude Code session running for days by what it did before the cut-off', async () => {
    await sql.exec('DELETE FROM code_assistant_meta');
    // One session from the week before last to this week: a call on last Tuesday, two after the cut-off.
    await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, commit_count, models_json, computed_at) VALUES ('long', 'u1', ?, ?, 5, NULL, ?)`, [LAST - 86400, WEEK_START + 60, NOW]);
    for (const [i, at] of [LAST - 86400, LAST + 86400, LAST + 4 * 86400, LAST + 5 * 86400, WEEK_START + 60].entries()) await call(`l${i}`, 'long', at);
    await week(LAST, 1);
    const w = await at(wednesday, 'week');
    expect(w.sessions.before).toBe(1);
    expect(w.commits.before).toBe(1);
    expect(w.spendUsd.before).toBeCloseTo(1, 6);
  });

  it('part of a week never comes to more than the whole the aggregator stored, and all of it is the same', async () => {
    await sql.exec('DELETE FROM code_assistant_meta');
    for (const [i, h] of [1, 30, 60, 90, 130, 160].entries()) await call(`w${i}`, i % 2 ? 'a' : `s${i}`, LAST + h * HOUR);
    await (await import('@/lib/pulse/code/aggregator')).runCodeHourlyAggregation();
    const row = (await sql.get<{ s: number; c: number; usd: number }>(`SELECT session_count AS s, commit_count AS c, spend_usd AS usd FROM code_metrics WHERE scope_type = 'user' AND scope_id = 'u1' AND granularity = 'week' AND period_start = ?`, [LAST]))!;
    await sql.run(`DELETE FROM code_metrics WHERE period_start = ?`, [WEEK_START]);
    let previous = 0;
    for (const h of [2, 40, 100, 150]) {
      const c = (await at(WEEK_START + h * HOUR, 'week')).commits.before!;
      expect(c).toBeGreaterThanOrEqual(previous);
      expect(c).toBeLessThanOrEqual(row.c);
      previous = c;
    }
    const whole = await at(WEEK_START + WEEK - 1, 'week');
    expect([whole.sessions.before, whole.commits.before]).toEqual([row.s, row.c]);
    expect(whole.spendUsd.before).toBeCloseTo(Number(row.usd), 6);
  });

  it('counts a running Codex session with its commits so far, and compares nothing once it ran into a later week', async () => {
    await sql.exec('DELETE FROM code_assistant_meta; DELETE FROM codex_actions; DELETE FROM code_metrics_vendor');
    await seedCodex();
    await sql.exec('DELETE FROM code_metrics_vendor');
    const codex = (id: string, first: number, last: number) => sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, 'u1', ?, ?, ?)`, [id, first, last, NOW]);
    const act = (id: string, session: string, when: number) => sql.run(`INSERT INTO codex_actions (id, user_id, session_id, commit_count, occurred_at) VALUES (?, 'u1', ?, 1, ?)`, [id, session, when]);
    await codex('codex:a', LAST + 60, LAST + 5 * 86400);
    await act('a1', 'codex:a', LAST + 3600);
    await act('a2', 'codex:a', LAST + 5 * 86400); // after the cut-off
    const before = async () => { const w = await buildCodePeriodWork({ scopeType: 'user', scopeId: 'u1', period: 'week', vendor: 'openai', nowS: wednesday }); return [w.sessions.before, w.commits.before, w.spendUsd.before]; };
    expect(await before()).toEqual([1, 1, 0]);
    await codex('codex:b', LAST + 60, WEEK_START + 60);
    await act('b1', 'codex:b', LAST + 3600);
    expect(await before()).toEqual([null, null, 0]);
  });

  it('compares nothing once retention has reached the same point', async () => {
    await sql.run(`INSERT INTO config (key, value) VALUES ('retention_code_days', '7') ON CONFLICT (key) DO UPDATE SET value = '7'`);
    try {
      await week(WEEK_START, 3, wednesday);
      expect((await at(wednesday, 'week')).sessions).toEqual({ now: 3, before: null });
    } finally { await sql.exec(`DELETE FROM config WHERE key = 'retention_code_days'`); }
  });
});
