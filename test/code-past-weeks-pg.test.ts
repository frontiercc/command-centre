// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse with Claude Code alone: work that arrives after the week's
// last run is counted in that week. A week retention has reached is left as it is.
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
const WEEK = 7 * 86400;
let thisWeek = 0;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  thisWeek = (await import('@/lib/pulse/period')).weekStart(Math.floor(Date.now() / 1000));
}, 180_000);
afterAll(async () => cleanup());
beforeEach(async () => {
  await sql.exec(`DELETE FROM code_assistant_meta; DELETE FROM code_session_stats; DELETE FROM code_metrics; DELETE FROM code_metrics_vendor; DELETE FROM department_history; DELETE FROM cowork_messages; DELETE FROM users; DELETE FROM config;`);
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('ana', 'ana@example.org', 'Platform')`);
});

const call = (id: string, session: string, at: number) => sql.run(
  `INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, output_tokens, tool_use_count, commit_count, cwd, occurred_at)
   VALUES (?, 'ana', ?, 'claude-opus-5-5', 1000, 0, 1, 1, '/work/app', ?)`, [id, session, at]);
const run = async () => (await import('@/lib/pulse/code/aggregator')).runCodeHourlyAggregation();
const week = async (start: number, vendor?: string) => Object.fromEntries((await sql.all<{ scope_id: string; s: number; c: number }>(
  `SELECT scope_id, session_count AS s, commit_count AS c FROM ${vendor ? 'code_metrics_vendor' : 'code_metrics'} WHERE granularity = 'week' AND period_start = ? ${vendor ? `AND vendor = '${vendor}'` : ''} ORDER BY scope_id`, [start]))
  .map(r => [r.scope_id, [r.s, r.c]]));

it('counts calls that arrive after the week ended, in the week they were made', async () => {
  const last = thisWeek - WEEK;
  await call('c1', 's1', last + 3600);
  await run();
  expect(await week(last)).toEqual({ ana: [1, 1], org: [1, 1], Platform: [1, 1] });
  await call('c2', 's1', thisWeek - 60);
  await call('c3', 's1', thisWeek + 1); // the same session, carried on into this week
  await call('c4', 's2', thisWeek - 30);
  await run();
  expect(await week(last)).toEqual({ ana: [2, 3], org: [2, 3], Platform: [2, 3] });
  expect((await week(thisWeek)).org).toEqual([1, 1]);
}, 60_000);

it('leaves a week alone when retention has reached it, or its sessions are gone', async () => {
  const at = thisWeek - 4 * WEEK;
  await call('c1', 's1', at + 60);
  await call('c2', 's2', at + 60);
  await run();
  expect((await week(at)).org).toEqual([2, 2]);
  await sql.run(`DELETE FROM code_assistant_meta`);
  await sql.run(`DELETE FROM code_session_stats`);
  await call('c3', 's3', at + 90);
  await run();
  expect((await week(at)).org).toEqual([2, 2]);
  const { setConfigValue } = await import('@/lib/config');
  await setConfigValue('retentionCodeDays', '14');
  for (const i of [4, 5, 6]) await call(`c${i}`, `s${i}`, at + 90);
  await run();
  expect((await week(at)).org).toEqual([2, 2]);
}, 60_000);

it.each([[undefined], ['all'], ['claude']])('a move leaves the weeks before it alone and is settled in its own week (%s)', async (vendor) => {
  const before = thisWeek - 2 * WEEK, last = thisWeek - WEEK;
  // Codex connected, so the per-product rows are kept too.
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES ('x', 'codex:x', 'ana', 'code_user_message', 'code', 'codex', ?)`, [thisWeek + 1]);
  await call('c1', 's1', before + 60);
  await call('c2', 's2', last + 60);
  await run();
  await sql.run(`UPDATE users SET department = 'Data' WHERE id = 'ana'`); // Platform is now empty
  await sql.run(`INSERT INTO department_history (id, user_id, from_department, to_department, source, is_move, changed_at) VALUES ('h1', 'ana', 'Platform', 'Data', 'directory', 1, ?)`, [last + 86400]);
  await call('c3', 's3', before + 90);
  await call('c4', 's4', last + 90);
  await run();
  expect(await week(before, vendor)).toEqual({ ana: [2, 2], org: [2, 2], Platform: [2, 2] });
  expect(await week(last, vendor)).toEqual({ ana: [2, 2], org: [2, 2], Data: [2, 2] });
}, 60_000);

/** Codex connected, so the per-product rows are kept too. */
const codex = () => sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES ('x', 'codex:x', 'ana', 'code_user_message', 'code', 'codex', ?)`, [thisWeek + 1]);

it('people, department and organisation agree when a session of the week is resumed after it', async () => {
  const last = thisWeek - WEEK;
  await codex();
  await call('c1', 's1', last + 60);
  await call('c2', 's2', last + 60);
  await run();
  expect(await week(last, 'claude')).toEqual({ ana: [2, 2], org: [2, 2], Platform: [2, 2] });
  await sql.run(`UPDATE users SET department = 'Data' WHERE id = 'ana'`);
  await sql.run(`INSERT INTO department_history (id, user_id, from_department, to_department, source, is_move, changed_at) VALUES ('h1', 'ana', 'Platform', 'Data', 'directory', 1, ?)`, [last + 86400]);
  await call('c3', 's1', thisWeek + 1); // resumed on Monday: the session now counts in this week
  await sql.run(`UPDATE config SET value = ? WHERE key IN ('code_weeks_changed_since', 'code_vendor_weeks_changed_since')`, [String(thisWeek - 1000)]);
  await run();
  for (const v of ['claude', 'all']) expect(await week(last, v)).toEqual({ ana: [1, 1], org: [1, 1], Data: [1, 1] });
  // And when it was the only one left: nobody's row stays behind.
  await call('c4', 's2', thisWeek + 1);
  await sql.run(`UPDATE config SET value = ? WHERE key = 'code_vendor_weeks_changed_since'`, [String(thisWeek - 1000)]);
  await call('c5', 's5', last - WEEK + 60);
  await run();
  const left = await week(last, 'claude');
  expect(left.ana?.[0] ?? 0).toBe(left.org[0]);
  expect(left.Data?.[0] ?? 0).toBe(left.org[0]);
}, 60_000);

it('the per-product weeks never shrink when retention has taken their sessions', async () => {
  const w = thisWeek - 3 * WEEK;
  await codex();
  for (const i of [1, 2, 3]) await call(`c${i}`, `s${i}`, w + 60);
  await run();
  const before = await week(w, 'claude');
  expect(before).toEqual({ ana: [3, 3], org: [3, 3], Platform: [3, 3] });
  await sql.exec(`DELETE FROM code_assistant_meta; DELETE FROM code_session_stats;`);
  await call('c9', 's9', w + 90);
  await run();
  for (const v of ['claude', 'all']) expect(await week(w, v)).toEqual(before);
  // The same once the week is past the retention setting, however many arrive.
  await (await import('@/lib/config')).setConfigValue('retentionCodeDays', '14');
  for (const i of [10, 11, 12, 13]) await call(`c${i}`, `s${i}`, w + 90);
  await run();
  for (const v of ['claude', 'all']) expect(await week(w, v)).toEqual(before);
}, 60_000);

it.each([['code_metrics', undefined], ['code_metrics_vendor', 'claude']])('saves a week whole (%s)', async (table, vendor) => {
  const w = thisWeek - 2 * WEEK;
  await codex();
  await call('c1', 's1', w + 60);
  await run();
  await call('c2', 's2', w + 90);
  await sql.exec(`CREATE FUNCTION boom() RETURNS trigger AS $$ BEGIN IF NEW.scope_type = 'function' AND NEW.granularity = 'week' AND NEW.period_start = ${w}
    THEN RAISE EXCEPTION 'cut short'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql; CREATE TRIGGER boom BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION boom();`);
  try { await expect(run()).rejects.toThrow(); } finally { await sql.exec(`DROP TRIGGER boom ON ${table}; DROP FUNCTION boom();`); }
  expect(await week(w, vendor)).toEqual({ ana: [1, 1], org: [1, 1], Platform: [1, 1] });
  await run();
  expect(await week(w, vendor)).toEqual({ ana: [2, 2], org: [2, 2], Platform: [2, 2] });
}, 60_000);

it.each([[undefined], ['claude']])('an erased account does not freeze its week for everyone else (%s)', async (vendor) => {
  const w = thisWeek - 2 * WEEK;
  await codex();
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('ben', 'ben@example.org', 'Platform')`);
  await call('a1', 's1', w + 60);
  await call('b1', 's2', w + 60);
  await sql.run(`UPDATE code_assistant_meta SET user_id = 'ben' WHERE id = 'b1'`);
  await run();
  expect(await week(w, vendor)).toEqual({ ana: [1, 1], ben: [1, 1], org: [2, 2], Platform: [2, 2] });
  await (await import('@/lib/db/queries')).deleteUserData('ben');
  await call('a2', 's3', w + 90);
  await run();
  const after = { ana: [2, 2], org: [3, 3], Platform: [3, 3] };
  expect(await week(w, vendor)).toEqual(after);
  await call('a3', 's3', w + 95); // the same session: one more commit, no more sessions
  await run();
  expect(await week(w, vendor)).toEqual({ ana: [2, 3], org: [3, 4], Platform: [3, 4] });
}, 60_000);

it('a page reading during the run never sees new people beside an old department', async () => {
  await call('c1', 's1', thisWeek + 1);
  await run();
  await call('c2', 's2', thisWeek + 1);
  let going = true;
  const seen: string[] = [];
  const reading = (async () => {
    while (going) {
      const rows = await sql.all<{ g: string; people: number; dept: number }>(`SELECT granularity AS g, SUM(n) FILTER (WHERE scope_type = 'user') AS people, SUM(n) FILTER (WHERE scope_type = 'function') AS dept
        FROM (SELECT DISTINCT ON (scope_type, scope_id, granularity) scope_type, granularity, session_count AS n FROM code_metrics ORDER BY scope_type, scope_id, granularity, id DESC) x GROUP BY 1`);
      for (const r of rows) if (Number(r.people) !== Number(r.dept)) seen.push(r.g);
    }
  })();
  await run();
  going = false;
  await reading;
  expect(seen).toEqual([]);
}, 60_000);
