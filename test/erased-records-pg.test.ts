// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// An erased person leaves closed FinOps months and saved reports: "Erased person", every amount
// unchanged, colleagues untouched. People erased before 1.8.4 are cleared from their old alert.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { deleteUserData } from '@/lib/db/queries';
import { clearEarlierErasures, eraseFromText } from '@/lib/privacy/erased-records';
import { isErasedId } from '@/lib/privacy/erased-label';

let sql: TestSql;
let cleanup: () => Promise<void>;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup?.());

const NOW = Math.floor(Date.now() / 1000);
const tokens = { input: 1, output: 2, cacheWrite: 3, cacheRead: 4 };
const row = (userId: string, displayName: string, usd: number) => ({ userId, displayName, codeUsd: usd, coworkUsd: 0, totalUsd: usd, tokens });
const month = () => ({
  period: '2026-01', status: 'closed', grandTotalUsd: 60,
  costCentres: [
    { name: 'Legal', code: 'L1', totalUsd: 30, users: [row('u-ada', 'Ada Lovelace', 10), row('u-grace', 'Grace Hopper', 20)] },
    { name: 'Sales', code: null, totalUsd: 5, users: [row('u-ada', 'Ada Lovelace', 5)] },
  ],
  unallocated: { totalUsd: 25, users: [row('u-x', 'Someone Else', 25)] },
  leaderboard: [row('u-x', 'Someone Else', 25), row('u-grace', 'Grace Hopper', 20), row('u-ada', 'Ada Lovelace', 15)],
});
type Month = ReturnType<typeof month>;
const readMonth = async (period = '2026-01') =>
  JSON.parse((await sql.get<{ s: string }>('SELECT snapshot_json AS s FROM chargeback_periods WHERE period = ?', [period]))!.s) as Month;

async function closeMonth(period = '2026-01', closedAt = NOW - 100) {
  await sql.run(`INSERT INTO chargeback_periods (period, status, closed_at, closed_by, snapshot_json) VALUES (?, 'closed', ?, 'admin@test.local', ?)`,
    [period, closedAt, JSON.stringify({ ...month(), period })]);
}
async function report(id: string, md: string, by = 'Grace Hopper', at = NOW - 100) {
  await sql.run(`INSERT INTO reports (id, report_type, period_start, period_end, generated_by, content_md, content_summary, generated_at)
    VALUES (?, 'on-demand', '2026-01-01', '2026-01-31', ?, ?, ?, ?)`, [id, by, md, md.slice(0, 40), at]);
}
const readReport = (id: string) => sql.get<{ md: string; summary: string; by: string }>('SELECT content_md AS md, content_summary AS summary, generated_by AS by FROM reports WHERE id = ?', [id]);

beforeEach(async () => {
  for (const t of ['alerts', 'coaching_actions', 'decision_log', 'ask_log', 'reports', 'chargeback_periods', 'admin_users', 'users']) await sql.run(`DELETE FROM ${t}`);
  for (const [id, email, name] of [['u-ada', 'ada@test.local', 'Ada Lovelace'], ['u-grace', 'grace@test.local', 'Grace Hopper']]) {
    await sql.run(`INSERT INTO users (id, email, display_name, source, first_seen_at, last_seen_at) VALUES (?, ?, ?, 'otel', ?, ?)`, [id, email, name, NOW, NOW]);
  }
});

describe('erasing a person', () => {
  it('takes them out of every list of a closed month and keeps every amount', async () => {
    await closeMonth();
    await deleteUserData('u-ada');
    const after = await readMonth();
    const text = JSON.stringify(after);
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('u-ada');

    const theirs = [...after.costCentres.flatMap(c => c.users), ...after.leaderboard].filter(u => u.displayName === 'Erased person');
    expect(theirs.map(u => u.totalUsd)).toEqual([10, 5, 15]);
    // One id for all their rows, so they still read as one person.
    expect(new Set(theirs.map(u => u.userId)).size).toBe(1);
    expect(isErasedId(theirs[0].userId)).toBe(true);

    // Nothing else moved: put their rows back and it is the month as closed.
    const id = theirs[0].userId;
    expect(JSON.parse(text.replaceAll(id, 'u-ada').replaceAll('Erased person', 'Ada Lovelace'))).toEqual(month());
  });

  it('keeps two erased people apart in the same month', async () => {
    await closeMonth();
    await deleteUserData('u-ada');
    await deleteUserData('u-grace');
    const erased = (await readMonth()).leaderboard.filter(u => u.displayName === 'Erased person');
    expect(new Set(erased.map(u => u.userId)).size).toBe(2);
  });

  it('takes their name, account name, email and id out of saved reports', async () => {
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, display_name, role, linked_cowork_user_id) VALUES ('a-ada', 'ada.l@test.local', 'x', 'Countess Lovelace', 'pulse', 'u-ada')`);
    await report('r1', '| Ada Lovelace | $15 |\nCountess Lovelace (ada.l@test.local, ADA@test.local) id u-ada.\n| Grace Hopper | $20 |', 'Ada Lovelace');
    await report('r2', 'Nothing about her: Grace Hopper only.');
    await deleteUserData('u-ada');
    const r1 = await readReport('r1');
    expect(r1?.md).toBe('| Erased person | $15 |\nErased person (Erased person, Erased person) id Erased person.\n| Grace Hopper | $20 |');
    expect(r1?.summary).not.toContain('Ada');
    expect(r1?.by).toBe('Erased person');
    expect((await readReport('r2'))?.md).toBe('Nothing about her: Grace Hopper only.');
  });
});

describe('what leads typed and marked done about an erased person', () => {
  it('loses every name they are known by, in both Pulses, and keeps the record and its figures', async () => {
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, display_name, role, linked_cowork_user_id) VALUES ('a-ada', 'ada.l@test.local', 'x', 'Countess Lovelace', 'pulse', 'u-ada')`);
    const action = (surface: string, key: string, text: string, note: string | null) => sql.run(
      `INSERT INTO coaching_actions (surface, department, action_key, action_text, metric, baseline, note, done_by, done_at) VALUES (?, 'Legal', ?, ?, 'deep_share', 0.4, ?, 'lead@test.local', ?)`, [surface, key, text, note, NOW]);
    await action('code', 'learn_from', 'Ask Countess Lovelace and Grace Hopper to show the team how they work.', 'Ada Lovelace agreed.');
    await action('cowork', 'learn_from', 'Ask ada@test.local to show the team how they work.', null);
    await action('code', 'other', 'Ask Grace Hopper to show the team how they work.', null);
    await sql.run(`INSERT INTO decision_log (card, department, recommended, chosen, headline, figures_json, note, decided_by, decided_at, look_again_at) VALUES ('c', 'Legal', 'a', 'a', 'Rest on Ada Lovelace', '{"who":"Ada Lovelace","share":0.4}', 'Agreed with Ada Lovelace', 'lead@test.local', ?, ?)`, [NOW, NOW]);
    await sql.run(`INSERT INTO ask_log (id, asked_at, asked_by, question, lookups_json, outcome, model) VALUES ('q', ?, 'lead@test.local', 'What did Ada Lovelace spend?', '[{"name":"people","input":{"person":"Ada Lovelace"}}]', 'answered', 'm')`, [NOW]);
    await deleteUserData('u-ada');
    expect(await sql.get(`SELECT headline, figures_json AS f, note FROM decision_log`)).toEqual({ headline: 'Rest on Erased person', f: '{"who":"Erased person","share":0.4}', note: 'Agreed with Erased person' });
    expect(await sql.get(`SELECT question, lookups_json AS l FROM ask_log`)).toEqual({ question: 'What did Erased person spend?', l: '[{"name":"people","input":{"person":"Erased person"}}]' });
    expect(await sql.all(`SELECT surface, action_key AS key, action_text AS text, note, baseline, done_by AS by FROM coaching_actions ORDER BY surface, action_key`)).toEqual([
      { surface: 'code', key: 'learn_from', text: 'Ask Erased person and Grace Hopper to show the team how they work.', note: 'Erased person agreed.', baseline: 0.4, by: 'lead@test.local' },
      { surface: 'code', key: 'other', text: 'Ask Grace Hopper to show the team how they work.', note: null, baseline: 0.4, by: 'lead@test.local' },
      { surface: 'cowork', key: 'learn_from', text: 'Ask Erased person to show the team how they work.', note: null, baseline: 0.4, by: 'lead@test.local' },
    ]);
  });
});

describe('alerts that name an erased person', () => {
  it('lose the name in their text and evidence, and stay valid', async () => {
    await sql.run(`INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, raw_evidence, status, generated_at) VALUES
      ('e1', NULL, 'policy', 'low', 'User data exported', 'Data for Ada Lovelace exported by admin on 2026-01-01.', NULL, 'open', ?),
      ('e2', NULL, 'anomaly', 'low', 'Unusual use', 'Ada Lovelace and Grace Hopper', '{"who":["Ada Lovelace"],"n":3}'::jsonb, 'open', ?)`, [NOW, NOW]);
    await deleteUserData('u-ada');
    const rows = await sql.all<{ id: string; e: string; who: string | null }>(`SELECT id, explanation AS e, raw_evidence->'who'->>0 AS who FROM alerts WHERE id IN ('e1', 'e2') ORDER BY id`);
    expect(rows).toEqual([
      { id: 'e1', e: 'Data for Erased person exported by admin on 2026-01-01.', who: null },
      { id: 'e2', e: 'Erased person and Grace Hopper', who: 'Erased person' },
    ]);
    expect((await sql.get<{ e: string }>(`SELECT explanation AS e FROM alerts WHERE title = 'User data erased (GDPR)'`))?.e).toContain('u-ada');
  });
});

it('erases a person whose name is a number that also stands bare in an alert', async () => {
  await sql.run(`UPDATE users SET display_name = '4021' WHERE id = 'u-ada'`);
  await sql.run(`INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, raw_evidence, status, generated_at) VALUES ('n1', NULL, 'anomaly', 'low', 'T', 'x', '{"events":4021,"who":"4021"}'::jsonb, 'open', ?)`, [NOW]);
  await deleteUserData('u-ada');
  expect((await sql.get<{ e: string }>(`SELECT raw_evidence::text AS e FROM alerts WHERE id = 'n1'`))?.e).toBe('{"who": "Erased person", "events": 4021}');
});

describe('eraseFromText', () => {
  const person = { userId: 'u-1', names: ['Mark'], emails: ['m@test.local'] };
  it('replaces whole words only, and a one-word name only with its capital', () => {
    expect(eraseFromText("Mark's spend rose. Marketing should mark this. DenMark.", person)).toBe("Erased person's spend rose. Marketing should mark this. DenMark.");
  });
  it('leaves longer emails and ids alone', () => {
    expect(eraseFromText('tom@test.local m@test.local.uk u-10 m@test.local.', person)).toBe('tom@test.local m@test.local.uk u-10 Erased person.');
  });
  it("leaves someone else's full name, and their email, alone", () => {
    expect(eraseFromText('| Mark Smith | $10 | Mark.Jones@test.local | Mark | $5 |', person)).toBe('| Mark Smith | $10 | Mark.Jones@test.local | Erased person | $5 |');
  });
  it('never cuts a department, cost centre or product out of a report', () => {
    const shared = { userId: 'u-1', names: ['Finance'], emails: ['finance@test.local'] };
    expect(eraseFromText('Finance spent $10 (finance@test.local)', shared, ['finance'])).toBe('Finance spent $10 (Erased person)');
    expect(eraseFromText('Customer Success spent $10; Claude Code $5', { userId: 'u-1', names: ['Customer Success', 'Claude Code'], emails: [] }, ['Customer Success'])).toBe('Customer Success spent $10; Claude Code $5');
    expect(eraseFromText('Claude Code, then Claude.', { userId: 'u-1', names: ['Claude'], emails: [] })).toBe('Claude Code, then Claude.');
  });
  it('treats a name as plain text, not a pattern', () => {
    expect(eraseFromText('A. (Bo) Lee and AX (Bo) Lee', { userId: 'u-1', names: ['A. (Bo) Lee'], emails: [] })).toBe('Erased person and AX (Bo) Lee');
  });
});

describe('people erased before 1.8.4', () => {
  const oldAlert = (label: string, id: string, at: number) => sql.run(
    `INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, status, generated_at) VALUES (?, NULL, 'policy', 'medium', 'User data erased (GDPR)', ?, 'open', ?)`,
    [`al-${id}`, `All data for ${label} (${id}) permanently deleted by admin on 2026-02-01T00:00:00.000Z. Reason: GDPR erasure request.`, at]);

  it('leaves the months and reports finished before their erasure, and the alert loses the name', async () => {
    await closeMonth('2026-01', NOW - 500);
    await closeMonth('2026-02', NOW - 10); // closed after the erasure: someone who came back
    await report('old', 'Ada Lovelace led.', 'Grace Hopper', NOW - 500);
    await report('new', 'Ada Lovelace led.', 'Grace Hopper', NOW - 10);
    await oldAlert('Ada Lovelace', 'u-ada', NOW - 100);

    expect(await clearEarlierErasures()).toBe(1);
    expect(JSON.stringify(await readMonth('2026-01'))).not.toContain('Ada');
    expect(await readMonth('2026-02')).toEqual({ ...month(), period: '2026-02' });
    expect((await readReport('old'))?.md).toBe('Erased person led.');
    expect((await readReport('new'))?.md).toBe('Ada Lovelace led.');
    const alert = await sql.get<{ e: string }>('SELECT explanation AS e FROM alerts');
    expect(alert?.e).toBe('All data for user u-ada permanently deleted by admin on 2026-02-01T00:00:00.000Z. Reason: GDPR erasure request.');

    // Nothing is left to do the next day.
    expect(await clearEarlierErasures()).toBe(0);
  });

  it('reads a name with brackets, and one known only by email', async () => {
    await report('r', 'Ada (Legal) Lovelace, then bob@test.local.', 'x', NOW - 500);
    await oldAlert('Ada (Legal) Lovelace', 'u-1', NOW - 100);
    await oldAlert('bob@test.local', 'u-2', NOW - 100);
    expect(await clearEarlierErasures()).toBe(2);
    expect((await readReport('r'))?.md).toBe('Erased person, then Erased person.');
  });
});
