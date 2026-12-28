// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse counts each person in one department: their login account's, else their activity
// record's. Weeks stored before the rule stay exactly as they are until new work arrives in one, which
// is then recounted from its own sessions. FinOps' cost centres, and a closed month, stay as they were.
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const session = { authenticated: true, role: 'admin', userId: 'x', email: 'x@test.local', department: null as string | null };
vi.mock('@/lib/auth/admin-auth', async orig => ({ ...await orig<typeof import('@/lib/auth/admin-auth')>(), getAdminSession: async () => session }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const WEEK = 7 * 86400;
const NOW = Math.floor(Date.now() / 1000);
let thisWeek = 0;

const run = async () => (await import('@/lib/pulse/code/aggregator')).runCodeHourlyAggregation();
const departments = async (start: number, table = 'code_metrics') => Object.fromEntries((await sql.all<{ d: string; s: number; usd: string; at: number }>(
  `SELECT scope_id AS d, session_count AS s, spend_usd AS usd FROM ${table} WHERE granularity = 'week' AND scope_type = 'function' AND period_start = ?`, [start])).map(r => [r.d, [Number(r.s), Number(r.usd)]]));
const stored = (scope: string, id: string, start: number, sessions: number, usd: number) => sql.run(
  `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, commit_count, computed_at) VALUES (?, ?, ?, ?, 'week', ?, ?, ?, ?)`,
  [scope, id, start, start + WEEK, usd, sessions, sessions, start + WEEK]);
const call = (id: string, user: string, at: number) => sql.run(
  `INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, output_tokens, commit_count, occurred_at) VALUES (?, ?, ?, 'claude-haiku-4-5', 1000000, 0, 1, ?)`, [id, user, `s-${id}`, at]);

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  thisWeek = (await import('@/lib/pulse/period')).weekStart(NOW);
  // Ana signs in as Data; her activity record says Platform. Ben is Platform either way; Cy has no login.
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('ana', 'ana@test.local', 'Platform'), ('ben', 'ben@test.local', 'Platform'), ('cy', 'cy@test.local', 'Legacy')`);
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id) VALUES ('la', 'ana@test.local', 'x', 'pulse', 'Data', 'ana'), ('lc', 'cy@test.local', 'x', 'pulse', 'Data', 'cy')`);
}, 200_000);
afterAll(async () => cleanup());

it.each([
  // What each version leaves in the settings: 1.10.5 keeps when weeks last changed, 1.10.1 did not for Claude Code's own rows.
  ['1.10.5', ['code_aggregator_last_run', 'code_weeks_changed_since', 'code_vendor_weeks_changed_since']],
  ['1.10.1', ['code_aggregator_last_run', 'code_vendor_weeks_changed_since']],
])('no stored past week changes on the first runs after an update from %s', async (_version, keys) => {
  const LONG_AGO = thisWeek - 40 * WEEK;
  // Everybody in both departments, as those versions stored them, some with their sessions still kept.
  for (const back of [1, 2, 5, 12, 30]) {
    const w = thisWeek - back * WEEK;
    for (const [d, s] of [['user:ana', 1], ['user:ben', 1], ['user:cy', 1], ['organisation:org', 3], ['function:Data', 2], ['function:Platform', 2], ['function:Legacy', 1]] as const) {
      const [scope, id] = d.split(':');
      await stored(scope, id, w, s, s);
      for (const v of ['all', 'claude']) await sql.run(
        `INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, commit_count, computed_at) VALUES (?, ?, ?, ?, ?, 'week', ?, ?, ?, ?)`, [v, scope, id, w, w + WEEK, s, s, s, w + WEEK]);
    }
    if (back <= 5) for (const id of ['ana', 'ben', 'cy']) {
      await sql.run(`INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, output_tokens, commit_count, occurred_at, ingested_at) VALUES (?, ?, ?, 'claude-haiku-4-5', 1000000, 0, 1, ?, ?)`, [`o${back}${id}`, id, `o${back}${id}`, w + 60, w + 60]);
      await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, commit_count, computed_at) VALUES (?, ?, ?, ?, 1, ?)`, [`o${back}${id}`, id, w + 60, w + 60, w + 120]);
    }
  }
  // Codex connected, so the per-product weeks are looked at too.
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at, ingested_at) VALUES ('cx', 'codex:x', 'ana', 'code_user_message', 'code', 'codex', ?, ?)`, [LONG_AGO, LONG_AGO]);
  for (const k of keys) await sql.run(`INSERT INTO config (key, value) VALUES (?, ?)`, [k, k === 'code_aggregator_last_run' ? new Date((NOW - 1) * 1000).toISOString() : String(NOW - 1)]);
  await call('new', 'ana', NOW); // work this week, which must not touch the weeks before
  const weeks = async () => [
    await sql.all(`SELECT * FROM code_metrics WHERE granularity = 'week' AND period_start < ? ORDER BY id`, [thisWeek]),
    await sql.all(`SELECT * FROM code_metrics_vendor WHERE granularity = 'week' AND period_start < ? ORDER BY id`, [thisWeek]),
  ];
  const before = await weeks();
  expect(before[0]).toHaveLength(35);
  await run();
  await run();
  expect(await weeks()).toEqual(before);
  expect(Object.keys(await departments(thisWeek))).toEqual(['Data']); // the running week follows the rule
  await sql.exec(`DELETE FROM code_metrics; DELETE FROM code_metrics_vendor; DELETE FROM code_assistant_meta; DELETE FROM code_session_stats; DELETE FROM cowork_messages; DELETE FROM config;`);
}, 200_000);

it('a stored week that cannot be recounted gains new work once, and loses nothing', async () => {
  const w = thisWeek - 2 * WEEK;
  // One more session than its people have: an erased person's. Ana is in both departments, as stored before.
  for (const [d, s] of [['user:ana', 1], ['user:ben', 1], ['organisation:org', 3], ['function:Data', 1], ['function:Platform', 3]] as const) await stored(d.split(':')[0], d.split(':')[1], w, s, s);
  for (const id of ['ana', 'ben']) await call(`k${id}`, id, w + 60);
  await sql.run(`INSERT INTO config (key, value) VALUES ('code_weeks_changed_since', ?)`, [String(NOW - 60)]);
  await call('late', 'ana', w + 90);
  for (let i = 0; i < 3; i++) {
    await sql.run(`UPDATE config SET value = ? WHERE key = 'code_weeks_changed_since'`, [String(NOW - 60)]);
    await run();
    expect(await departments(w)).toEqual({ Data: [2, 2], Platform: [3, 3] });
  }
  await sql.exec(`DELETE FROM code_metrics; DELETE FROM code_assistant_meta; DELETE FROM code_session_stats; DELETE FROM config WHERE key LIKE 'code_%';`);
}, 200_000);

it('puts new work in one department, on every page that groups by it, and FinOps stays as it was', async () => {
  const { buildChargeback } = await import('@/lib/finance/chargeback');
  const last = thisWeek - WEEK;
  for (const id of ['ana', 'ben', 'cy']) { await call(`n-${id}`, id, NOW - 60); await call(`p-${id}`, id, last + 60); }
  const period = new Date().toISOString().slice(0, 7);
  const centres = async () => { const r = await buildChargeback(period); return r.costCentres.map(c => [c.name, c.totalUsd, c.users.map(u => u.userId).sort()]).sort(); };
  const before = await centres();
  await sql.run(`INSERT INTO chargeback_periods (period, status, closed_at, closed_by, snapshot_json, estimated) VALUES ('2025-01', 'closed', 1, 'a', '{"period":"2025-01"}', 0)`);
  await run();
  expect(await centres()).toEqual(before);
  expect(before.map(c => c[0])).toEqual(['Legacy', 'Platform']); // by the activity record, as always
  expect((await sql.get<{ j: string }>(`SELECT snapshot_json AS j FROM chargeback_periods WHERE period = '2025-01'`))!.j).toBe('{"period":"2025-01"}');

  expect(Object.keys(await departments(last)).sort()).toEqual(['Data', 'Platform']);
  expect((await departments(last)).Data[0]).toBe(2);
  expect((await departments(last)).Platform[0]).toBe(1);

  const list = await (await (await import('@/app/api/pulse/code/depts/route')).GET(new NextRequest('http://localhost/api/pulse/code/depts'))).json();
  expect(list.depts.map((d: { department: string; member_count: number }) => [d.department, d.member_count]).sort()).toEqual([['Data', 2], ['Platform', 1]]);
  const { getCodeDeptMembers } = await import('@/lib/pulse/code/dept');
  expect((await getCodeDeptMembers('Platform')).map(m => m.user_id)).toEqual(['ben']);
  expect((await getCodeDeptMembers('Data')).map(m => m.user_id).sort()).toEqual(['ana', 'cy']);
  const { buildCodeUsersList } = await import('@/lib/pulse/code/users-list');
  expect((await buildCodeUsersList('Data', 'all')).rows.map(r => r.user_id).sort()).toEqual(['ana', 'cy']);
  const { peopleById, resolvePerson } = await import('@/lib/finance/spend-review/people');
  const client = await (await import('@/lib/db/client')).getTypedClient();
  expect((await peopleById(client, ['ana', 'ben'])).get('ana')!.department).toBe('Data');
  expect((await resolvePerson(client, 'ben')).department).toBe('Platform');
}, 200_000);

it('with two login accounts, the oldest that names a department decides whether a colleague may open the page', async () => {
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES ('lb', 'ben2@test.local', 'x', 'pulse', 'Data', 'ben', ?), ('lb0', 'ben0@test.local', 'x', 'pulse', 'Platform', 'ben', ?)`, [NOW, NOW - 86400]);
  Object.assign(session, { role: 'code' });
  const { GET } = await import('@/app/api/pulse/code/me/route');
  const open = async (department: string) => { session.department = department; return (await GET(new NextRequest('http://localhost/api/pulse/code/me?userId=ben'))).status; };
  expect([await open('Platform'), await open('Data')]).toEqual([200, 403]);
}, 200_000);
