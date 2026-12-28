// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Work Pulse's All view, past weeks: a prompt graded after its week ended is
// counted in that week, a week whose prompts retention has removed never
// shrinks, and someone who moved department counts once,
// in the department they were in when the week ended.
import { it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@anthropic-ai/sdk', () => ({ default: vi.fn().mockImplementation(function () { return { messages: { create: vi.fn() } }; }) }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
const WEEK = 7 * 86400;
let thisWeek = 0;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  thisWeek = (await import('@/lib/pulse/period')).weekStart(NOW);
}, 180_000);
afterAll(async () => cleanup());
beforeEach(async () => {
  await sql.exec(`DELETE FROM pulse_classifications; DELETE FROM pulse_events; DELETE FROM cowork_messages; DELETE FROM pulse_metrics;
    DELETE FROM pulse_metrics_vendor; DELETE FROM department_history; DELETE FROM admin_users; DELETE FROM users; DELETE FROM config;`);
  for (const [id, dept] of [['ana', 'Finance'], ['ben', 'Finance'], ['cy', 'Legal']]) {
    await sql.run(`INSERT INTO users (id, email) VALUES (?, ?)`, [id, `${id}@example.org`]);
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id) VALUES (?, ?, '__otel_pending__', 'pulse', ?, ?)`, [`a-${id}`, `${id}@example.org`, dept, id]);
  }
});

let n = 0;
async function prompt(user: string, at: number, tier: number, source = 'otel'): Promise<string> {
  const id = `m${++n}`;
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', 'cowork', ?, ?)`, [id, `s-${id}`, user, source, at]);
  await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES (?, ?, ?, 'analysis', 0.9, 'test', ?)`, [id, user, tier, Math.floor(Date.now() / 1000)]);
  return id;
}
const run = async () => (await import('@/lib/pulse/aggregator')).runHourlyAggregation();
async function week(start: number, table = 'pulse_metrics', vendor?: string): Promise<Record<string, number[]>> {
  const rows = await sql.all<{ scope_id: string; t1: number; t2: number; t3: number; n: number }>(
    `SELECT scope_id, tier_1_count AS t1, tier_2_count AS t2, tier_3_count AS t3, event_count AS n FROM ${table}
      WHERE granularity = 'week' AND period_start = ? ${vendor ? `AND vendor = '${vendor}'` : ''} ORDER BY scope_id`, [start]);
  return Object.fromEntries(rows.map(r => [r.scope_id, [r.t1, r.t2, r.t3, r.n]]));
}

it('counts a prompt graded after its week ended, for the person and the department', async () => {
  const last = thisWeek - WEEK;
  await prompt('ana', last + 3600, 1);
  await run();
  expect(await week(last)).toEqual({ ana: [1, 0, 0, 1], Finance: [1, 0, 0, 1] });
  await prompt('ana', thisWeek - 60, 3);
  await prompt('cy', thisWeek - 30, 2);
  await run();
  expect(await week(last)).toEqual({ ana: [1, 0, 1, 2], Finance: [1, 0, 1, 2], cy: [0, 1, 0, 1], Legal: [0, 1, 0, 1] });
  const [row] = await sql.all<{ dds: number; period_end: number }>(`SELECT dds, period_end FROM pulse_metrics WHERE granularity = 'week' AND scope_id = 'ana' AND period_start = ?`, [last]);
  expect(row).toMatchObject({ dds: 2, period_end: thisWeek });
  // Again: one row a scope and week, the same figures.
  await run();
  expect(Object.keys(await week(last))).toHaveLength(4);
}, 60_000);

it.each([['otel', 'pulse_metrics', undefined], ['chatgpt_chat', 'pulse_metrics_vendor', 'openai']] as const)(
  'never shrinks a week retention has removed prompts from (%s)', async (source, table, vendor) => {
    const older = thisWeek - 2 * WEEK, oldest = thisWeek - 3 * WEEK;
    const gone = [await prompt('ana', older + 60, 1, source), await prompt('ana', older + 120, 2, source), await prompt('ben', older + 60, 2, source), await prompt('ana', oldest + 60, 3, source)];
    await run();
    const before = await week(oldest, table, vendor);
    for (const id of gone) { await sql.run('DELETE FROM pulse_classifications WHERE cowork_message_id = ?', [id]); await sql.run('DELETE FROM cowork_messages WHERE id = ?', [id]); }
    // One late prompt in a week that has lost three.
    await prompt('cy', older + 300, 3, source);
    await prompt('ana', older + 400, 3, source);
    await run();
    expect(await week(older, table, vendor)).toEqual({ ana: [1, 1, 0, 2], ben: [0, 1, 0, 1], cy: [0, 0, 1, 1], Finance: [1, 2, 0, 3], Legal: [0, 0, 1, 1] });
    expect(await week(oldest, table, vendor)).toEqual(before);
  }, 60_000);

const move = (person: string, from: string, to: string, at: number, isMove: 0 | 1 = 1) => Promise.all([
  sql.run(`UPDATE admin_users SET department = ? WHERE id = ?`, [to, `a-${person}`]),
  sql.run(`INSERT INTO department_history (id, user_id, admin_user_id, from_department, to_department, source, is_move, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [`h${++n}`, person, `a-${person}`, from, to, isMove ? 'directory' : 'manual', isMove, at]),
]);

/** Dates past rows as saved a day into their own week, as they are when the job has run all along. */
const savedInTheirWeek = async () => {
  for (const t of ['pulse_metrics', 'pulse_metrics_vendor']) await sql.run(`UPDATE ${t} SET computed_at = period_start + 86400 WHERE granularity = 'week' AND period_start < ?`, [thisWeek]);
};

it.each([['otel', 'pulse_metrics', undefined], ['otel', 'pulse_metrics_vendor', 'claude'], ['chatgpt_chat', 'pulse_metrics_vendor', 'openai']] as const)(
  'a move leaves the weeks before it alone, even when the old department empties (%s, %s)', async (source, table, vendor) => {
    const before = thisWeek - 2 * WEEK, last = thisWeek - WEEK;
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, 's', 'ben', 'cowork_user_message', 'cowork', 'chatgpt_chat', ?)`, [`seen${++n}`, NOW]); // OpenAI connected
    await prompt('cy', before + 60, 3, source);
    await prompt('cy', last + 60, 2, source);
    await prompt('ana', last + 60, 1, source);
    await run();
    await savedInTheirWeek();
    // Cy leaves Legal, its only member, on the Wednesday of last week.
    await move('cy', 'Legal', 'Finance', last + 2 * 86400);
    await prompt('cy', before + 90, 1, source); // late, for the week before the move
    await prompt('cy', last + 90, 1, source);   // late, for the week of the move
    await run();
    expect(await week(before, table, vendor)).toEqual({ cy: [1, 0, 1, 2], Legal: [1, 0, 1, 2] });
    expect(await week(last, table, vendor)).toEqual({ ana: [1, 0, 0, 1], cy: [1, 1, 0, 2], Finance: [2, 1, 0, 3] });
  }, 60_000);

it('a department set by hand is a correction: it stands for the past too', async () => {
  const last = thisWeek - WEEK;
  await prompt('cy', last + 60, 3);
  await run();
  await savedInTheirWeek();
  await move('cy', 'Legal', 'Finance', NOW, 0);
  await prompt('cy', last + 90, 1);
  await run();
  expect(await week(last)).toEqual({ cy: [1, 0, 1, 2], Finance: [1, 0, 1, 2] });
}, 60_000);

it('leaves department rows alone where nobody changed, and keeps one nobody accounts for', async () => {
  const older = thisWeek - 2 * WEEK;
  await prompt('cy', older + 60, 3);
  await prompt('ana', older + 60, 1);
  await run();
  // Cy's account is gone, with no record of a move.
  await sql.run(`DELETE FROM admin_users WHERE id = 'a-cy'`);
  await sql.run(`UPDATE pulse_metrics SET event_count = 77 WHERE scope_id = 'Finance' AND granularity = 'week' AND period_start = ?`, [older]);
  await sql.run(`DELETE FROM config`); // as on the first run after an upgrade: every week is read again
  await run();
  expect(await week(older)).toMatchObject({ Finance: [1, 0, 0, 77], Legal: [0, 0, 1, 1] });
  await sql.run(`UPDATE pulse_metrics SET event_count = 1 WHERE scope_id = 'Finance' AND granularity = 'week' AND period_start = ?`, [older]);
  await prompt('ana', older + 90, 2);
  await run();
  expect(await week(older)).toMatchObject({ Finance: [1, 1, 0, 2], Legal: [0, 0, 1, 1] });
}, 60_000);

it('settles a move made in the week just ended, though nothing was graded late', async () => {
  const last = thisWeek - WEEK;
  await prompt('cy', last + 60, 3);
  await run();
  await savedInTheirWeek();
  await move('cy', 'Legal', 'Finance', last + 2 * 86400);
  await sql.run(`UPDATE pulse_classifications SET classified_at = ?`, [thisWeek - 7200]);
  await (await import('@/lib/config')).setConfigValue('pulseWeeksGradedSince', String(thisWeek - 3600)); // the last run was on Sunday night
  await run();
  expect(await week(last)).toEqual({ cy: [0, 0, 1, 1], Finance: [0, 0, 1, 1] });
}, 60_000);

/** Refuses a department's row for one week, as a run cut short after its people were counted. */
async function cutShort(table: string, start: number, work: () => Promise<void>) {
  await sql.exec(`CREATE FUNCTION boom() RETURNS trigger AS $$ BEGIN IF NEW.scope_type = 'function' AND NEW.granularity = 'week' AND NEW.period_start = ${start}
    THEN RAISE EXCEPTION 'cut short'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql; CREATE TRIGGER boom BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION boom();`);
  try { await expect(work()).rejects.toThrow(); } finally { await sql.exec(`DROP TRIGGER boom ON ${table}; DROP FUNCTION boom();`); }
}

it('saves a week whole: a run cut short leaves people and department in step, and the next one finishes it', async () => {
  const w = thisWeek - 3 * WEEK;
  await prompt('ana', w + 60, 1);
  await run();
  await prompt('ana', w + 90, 3);
  await cutShort('pulse_metrics', w, run);
  expect(await week(w)).toEqual({ ana: [1, 0, 0, 1], Finance: [1, 0, 0, 1] });
  await run();
  expect(await week(w)).toEqual({ ana: [1, 0, 1, 2], Finance: [1, 0, 1, 2] });
}, 60_000);

it('a department with a deleted account still gains what its other people gain', async () => {
  const w = thisWeek - 2 * WEEK;
  await prompt('ana', w + 60, 1);
  await prompt('ben', w + 60, 2);
  await run();
  await sql.run(`DELETE FROM admin_users WHERE id = 'a-ben'`);
  await prompt('ana', w + 90, 3);
  await run();
  expect(await week(w)).toMatchObject({ Finance: [1, 1, 1, 3] });
  await run(); // counted once, however often the week is read
  expect(await week(w)).toMatchObject({ Finance: [1, 1, 1, 3] });
}, 60_000);

it('settles every view again on the first run after an upgrade, so All is Claude and OpenAI together', async () => {
  const w = thisWeek - 3 * WEEK;
  await prompt('cy', w + 60, 3);
  await prompt('cy', w + 90, 1, 'chatgpt_chat');
  await run();
  await savedInTheirWeek();
  // As an older version left them: the vendor rows in the department Cy moved to since.
  await move('cy', 'Legal', 'Finance', w + 2 * WEEK);
  await sql.run(`UPDATE pulse_metrics_vendor SET scope_id = 'Finance' WHERE granularity = 'week' AND scope_type = 'function' AND scope_id = 'Legal' AND period_start = ?`, [w]);
  await sql.run(`UPDATE pulse_metrics_vendor SET computed_at = ?`, [NOW - 60]);
  await sql.run(`DELETE FROM config WHERE key = 'pulse_weeks_graded_since'`);
  await sql.run(`UPDATE pulse_classifications SET classified_at = ?`, [w + 100]);
  await run();
  expect(await week(w)).toEqual({ cy: [1, 0, 1, 2], Legal: [1, 0, 1, 2] });
  expect(await week(w, 'pulse_metrics_vendor', 'claude')).toEqual({ cy: [0, 0, 1, 1], Legal: [0, 0, 1, 1] });
  expect(await week(w, 'pulse_metrics_vendor', 'openai')).toEqual({ cy: [1, 0, 0, 1], Legal: [1, 0, 0, 1] });
}, 60_000);

it('saves only the rows that changed, and finds a prompt graded a while before it was stored', async () => {
  const w = thisWeek - 2 * WEEK;
  for (const p of ['ana', 'ben', 'cy']) await prompt(p, w + 60, 1);
  await run();
  await sql.run(`UPDATE pulse_metrics SET computed_at = 1 WHERE granularity = 'week' AND period_start = ?`, [w]);
  const id = await prompt('ana', w + 90, 2);
  await sql.run(`UPDATE pulse_classifications SET classified_at = classified_at - 700 WHERE cowork_message_id = ?`, [id]); // stamped 12 minutes before the last run
  await run();
  expect(await sql.all(`SELECT scope_id FROM pulse_metrics WHERE granularity = 'week' AND period_start = ? AND computed_at > 1 ORDER BY scope_type`, [w]))
    .toEqual([{ scope_id: 'Finance' }, { scope_id: 'ana' }]);
}, 60_000);

it('someone put by hand into a department with a deleted account is counted there once, and nobody is lost', async () => {
  const w = thisWeek - 2 * WEEK;
  await sql.run(`INSERT INTO users (id, email) VALUES ('dee', 'dee@example.org')`);
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id) VALUES ('a-dee', 'dee@example.org', '__otel_pending__', 'pulse', 'Legal', 'dee')`);
  for (const p of ['ana', 'ben', 'cy', 'dee']) await prompt(p, w + 60, 1);
  await run();
  await savedInTheirWeek();
  // Ben's account and Dee's go; Cy is put into Finance by hand.
  await sql.run(`DELETE FROM admin_users WHERE id IN ('a-ben', 'a-dee')`);
  await move('cy', 'Legal', 'Finance', NOW, 0);
  await prompt('ana', w + 90, 2);
  await run();
  const now = { ana: [1, 1, 0, 2], ben: [1, 0, 0, 1], cy: [1, 0, 0, 1], dee: [1, 0, 0, 1], Finance: [3, 1, 0, 4], Legal: [1, 0, 0, 1] };
  expect(await week(w)).toEqual(now);
  await run();
  expect(await week(w)).toEqual(now);
  await prompt('cy', w + 95, 3);
  await run();
  expect(await week(w)).toMatchObject({ Finance: [3, 1, 1, 5], Legal: [1, 0, 0, 1] });
}, 60_000);

it('a first run cut short is finished by the next one', async () => {
  const w = thisWeek - 3 * WEEK;
  await prompt('cy', w + 60, 3);
  await run();
  await move('cy', 'Legal', 'Finance', w + 2 * WEEK);
  await sql.run(`UPDATE pulse_metrics SET scope_id = 'Finance', computed_at = ? WHERE granularity = 'week' AND scope_type = 'function' AND scope_id = 'Legal' AND period_start = ?`, [NOW - 60, w]);
  await prompt('ana', w - WEEK + 60, 1);
  await sql.run(`DELETE FROM config`);
  await cutShort('pulse_metrics', w - WEEK, run);
  await run();
  expect(await week(w)).toEqual({ cy: [0, 0, 1, 1], Legal: [0, 0, 1, 1] });
}, 60_000);

it('two runs at once neither deadlock nor disagree', async () => {
  const w = thisWeek - 2 * WEEK;
  for (const p of ['ana', 'ben', 'cy']) for (let i = 0; i < 3; i++) await prompt(p, w + i, 1 + i);
  await run();
  await savedInTheirWeek();
  await move('cy', 'Legal', 'Finance', NOW, 0);
  for (const p of ['ana', 'ben', 'cy']) await prompt(p, w + 90, 2);
  await Promise.all([run(), run(), run()]);
  await run();
  expect(await week(w)).toEqual({ ana: [1, 2, 1, 4], ben: [1, 2, 1, 4], cy: [1, 2, 1, 4], Finance: [3, 6, 3, 12] });
}, 60_000);
