// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A report's alerts: every alert raised in the period is counted in code, by where it stands, and
// the counts and the examples never reach outside the period or past a chosen department.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { TestSql } from './helpers/sql';
import { createTestDatabase } from './helpers/db';

const create = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/sdk', () => ({ default: vi.fn().mockImplementation(function () { return { messages: { create } }; }) }));

const START = '2026-10-01';
const END = '2026-10-31';
const IN = Date.UTC(2026, 9, 31, 20) / 1000; // the last evening of the period
const BEFORE = Date.UTC(2026, 8, 20) / 1000;

let sql: TestSql;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('s', 's@test.local', 'Sales'), ('l', 'l@test.local', 'Old team')`);
  // The sign-in account's department is the one that counts, as everywhere else.
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id) VALUES ('al', 'l@test.local', 'x', 'pulse', 'Legal', 'l')`);
  let n = 0;
  const alert = (user: string, status: string, at: number, title = 'Alert') => sql.run(
    `INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, raw_evidence, status, generated_at) VALUES (?, ?, 'risk', 'low', ?, 'x', '{}', ?, ?)`,
    [`a${++n}`, user, title, status, at]);
  for (let i = 0; i < 30; i++) await alert('s', 'open', IN - i);
  for (let i = 0; i < 4; i++) await alert('l', 'resolved', IN - 100 - i);
  await alert('l', 'dismissed', IN - 200);
  await alert('l', 'acknowledged', IN - 201);
  for (let i = 0; i < 3; i++) await alert('s', 'open', BEFORE, 'Raised in September');
  const { setConfigValue } = await import('@/lib/config');
  await setConfigValue('anthropicAiApiKey', 'sk-test');
}, 240_000);
afterAll(async () => cleanup());
beforeEach(() => create.mockReset().mockResolvedValue({ content: [{ type: 'text', text: 'REPORT' }] }));

async function report(sections: string[], department?: string) {
  const { generateGovernanceReport } = await import('@/lib/anthropic/ai');
  const md = await generateGovernanceReport(START, END, sections, department);
  const call = create.mock.calls[0][0] as { system: string; messages: Array<{ content: string }> };
  return { md, system: call.system, data: call.messages[0].content };
}

describe('alerts in a report', () => {
  it('are all counted, by status, inside the period only', async () => {
    const { system, data } = await report(['alerts']);
    expect(system).toContain('| Open | 30 |');
    expect(system).toContain('| Acknowledged | 1 |');
    expect(system).toContain('| Resolved | 4 |');
    expect(system).toContain('| Dismissed | 1 |');
    expect(system).toContain('| Total on record | 36 |');
    expect(data).not.toContain('Raised in September');
  });

  it('say so when a department narrows them, and that nothing else is narrowed', async () => {
    const { md, system } = await report(['alerts'], 'Legal');
    expect(system).toContain('| Open | 0 |');
    expect(system).toContain('| Total on record | 6 |');
    expect(md).toMatch(/^> \*\*Department: Legal\.\*\* Only the alerts are for this department\. Everything else covers the whole organisation\./);
  });

  it('never say there were none, or that the count is all of them, once closed alerts may be gone', async () => {
    const { renderAlertSection, closedAlertsDeletedAfter } = await import('@/lib/reports/alert-section');
    const none = { open: 0, acknowledged: 0, resolved: 0, dismissed: 0, total: 0 };
    const text = renderAlertSection(none, START, END, { deleted: { days: 90, all: false } });
    expect(text).toContain('No alerts raised from 2026-10-01 to 2026-10-31 are still on record.');
    expect(text).toContain('Resolved and dismissed alerts older than 90 days are deleted');
    expect(renderAlertSection(none, START, END, { deleted: null })).not.toMatch(/No alerts were raised/);
    expect(renderAlertSection(none, START, END, { deleted: { days: 90, all: true } })).toContain('so those from this period are not counted');
    const from = Date.UTC(2026, 9, 1) / 1000, until = from + 31 * 86400;
    expect(await closedAlertsDeletedAfter(from, until, from + 91 * 86400)).toEqual({ days: 90, all: false });
    expect(await closedAlertsDeletedAfter(from, until, from + 80 * 86400)).toBeNull();
    expect(await closedAlertsDeletedAfter(from, until, until + 91 * 86400)).toEqual({ days: 90, all: true });
  });

  it('are counted for a department by the same rule on the Alerts page', async () => {
    const { countAlertsByStatusAndType } = await import('@/app/api/alerts/alert-counts');
    const { getAlerts } = await import('@/lib/db/queries');
    const counted = (await countAlertsByStatusAndType('Legal')).reduce((a, r) => a + r.count, 0);
    expect(counted).toBe(6);
    expect((await getAlerts({ department: 'Legal' })).length).toBe(counted);
    expect(await countAlertsByStatusAndType('Old team')).toEqual([]);
  });

  it('never claim a department for a report with no alerts in it', async () => {
    const { md } = await report(['data_sources'], 'Legal');
    expect(md).toMatch(/^> \*\*Whole organisation\.\*\*/);
  });
});
