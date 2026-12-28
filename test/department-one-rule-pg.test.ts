// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// One rule for who is in a department, in every Work Pulse figure: the login
// account's department when it has one, else the activity record's, and each
// person once. The stored rows, the department page and the departments list agree.
import { readFileSync } from 'fs';
import path from 'path';
import { it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@anthropic-ai/sdk', () => ({ default: vi.fn().mockImplementation(function () { return { messages: { create: vi.fn() } }; }) }));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, role: 'admin', userId: 'admin-1', email: 'admin@example.org', department: null })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
const WEEK = 7 * 86400;
let thisWeek = 0;
let n = 0;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  thisWeek = (await import('@/lib/pulse/period')).weekStart(NOW);
}, 180_000);
afterAll(async () => cleanup());

const person = (id: string, recordDept: string | null) =>
  sql.run(`INSERT INTO users (id, email, display_name, department) VALUES (?, ?, ?, ?)`, [id, `${id}@example.org`, id, recordDept]);
const login = (id: string, linked: string, dept: string | null, createdAt = 1000, source: string | null = null) =>
  sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, department_source, linked_cowork_user_id, created_at) VALUES (?, ?, 'x', 'pulse', ?, ?, ?, ?)`,
    [id, `${id}@example.org`, dept, source, linked, createdAt]);
async function prompt(user: string, at: number, tier = 2, source = 'otel') {
  const id = `m${++n}`;
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', 'cowork', ?, ?)`, [id, `s-${id}`, user, source, at]);
  await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES (?, ?, ?, 'analysis', 0.9, 'test', ?)`, [id, user, tier, NOW]);
}
const hourly = async () => (await import('@/lib/pulse/aggregator')).runHourlyAggregation();
const daily = async () => (await import('@/lib/pulse/aggregator')).runDailyAggregation();
/** Department rows: name to prompts. */
async function rows(where: string, table = 'pulse_metrics'): Promise<Record<string, number>> {
  const r = await sql.all<{ d: string; n: number }>(`SELECT DISTINCT ON (scope_id) scope_id AS d, event_count AS n FROM ${table}
    WHERE scope_type = 'function' AND ${where} ORDER BY scope_id, computed_at DESC, id DESC`);
  return Object.fromEntries(r.map(x => [x.d, x.n]));
}
const rolling = `granularity = 'rolling'`;
const week = (start: number) => `granularity = 'week' AND period_start = ${start}`;

beforeEach(async () => {
  await sql.exec(`DELETE FROM cowork_session_stats; DELETE FROM cowork_sessions; DELETE FROM pulse_classifications; DELETE FROM cowork_messages; DELETE FROM pulse_metrics;
    DELETE FROM pulse_metrics_vendor; DELETE FROM department_history; DELETE FROM admin_users; DELETE FROM users; DELETE FROM config;`);
  await person('ana', 'Sales'); await login('l-ana', 'ana', 'Finance');         // the login wins
  await person('rex', 'Finance');                                                // no login at all
  await person('blank', 'Finance'); await login('l-blank', 'blank', '');         // a login with no department
  await person('told', 'Finance'); await login('l-told', 'told', 'Finance', 1000, 'telemetry'); // unconfirmed: still counts
  await person('two', null); await login('l-two-a', 'two', 'Finance', 1000); await login('l-two-b', 'two', 'Legal', 2000);
});

it('every department row counts the same people, each once', async () => {
  const last = thisWeek - WEEK;
  for (const p of ['ana', 'rex', 'blank', 'told', 'two']) { await prompt(p, last + 60); await prompt(p, NOW - 1); }
  await prompt('ana', NOW - 1, 1, 'chatgpt_chat');
  const inRolling = last + 60 >= NOW - WEEK ? 11 : 6;
  await hourly();
  expect(await rows(week(last))).toEqual({ Finance: 5 });
  // A login department nobody counts in still has its (empty) row, as before.
  expect(await rows(rolling)).toEqual({ Finance: inRolling, Legal: 0 });
  expect(await rows(`vendor = 'claude' AND ${rolling}`, 'pulse_metrics_vendor')).toEqual({ Finance: inRolling - 1, Legal: 0 });
  expect(await rows(`vendor = 'claude' AND ${week(last)}`, 'pulse_metrics_vendor')).toEqual({ Finance: 5 });
  await sql.run(`DELETE FROM pulse_metrics WHERE ${rolling}`);
  await daily();
  expect(await rows(rolling)).toEqual({ Finance: inRolling });

  const { GET } = await import('@/app/api/pulse/dept/[dept]/route');
  const page = await (await GET(new NextRequest('http://x/api/pulse/dept/Finance?fresh=1'), { params: Promise.resolve({ dept: 'Finance' }) })).json();
  expect(page.members.map((m: { id: string }) => m.id).sort()).toEqual(['ana', 'blank', 'rex', 'told', 'two']);
  const list = await (await (await import('@/app/api/pulse/depts/route')).GET(new NextRequest('http://x/api/pulse/depts'))).json();
  expect(list.depts.map((d: { department: string; member_count: number }) => [d.department, d.member_count])).toEqual([['Finance', 5]]);
}, 60_000);

it('the first run after the upgrade brings past weeks to the same rule, counting nobody twice', async () => {
  const w = thisWeek - 5 * WEEK;
  // Dan's login was deleted after the week was saved, so its row already holds his work.
  await person('dan', 'Ops'); await person('ola', 'Ops'); await login('l-ola', 'ola', 'Ops');
  for (const p of ['ana', 'rex', 'two', 'dan', 'ola']) await prompt(p, w + 60);
  await sql.run(`UPDATE pulse_classifications SET classified_at = ?`, [w + 120]);
  // As the version before left them: login accounts only, someone with two logins in both.
  for (const [scope, id, count] of [['user', 'ana', 1], ['user', 'rex', 1], ['user', 'two', 1], ['user', 'dan', 1], ['user', 'ola', 1],
    ['function', 'Finance', 2], ['function', 'Legal', 1], ['function', 'Ops', 2]] as const) {
    await sql.run(`INSERT INTO pulse_metrics (scope_type, scope_id, period_start, period_end, granularity, tier_1_count, tier_2_count, tier_3_count, event_count, computed_at)
      VALUES (?, ?, ?, ?, 'week', 0, ?, 0, ?, ?)`, [scope, id, w, w + WEEK, count, count, NOW - 7200]);
  }
  await sql.run(`INSERT INTO config (key, value) VALUES ('pulse_weeks_graded_since', ?)`, [String(NOW - 3600)]);
  const file = readFileSync(path.join(process.cwd(), 'lib/db/migrations-pg/0080_one_department_rule.sql'), 'utf8');
  for (const statement of file.split('--> statement-breakpoint')) await sql.exec(statement);
  // An instance of the version before finishes a run after the upgrade: the recount still happens.
  await sql.run(`UPDATE config SET value = ? WHERE key = 'pulse_weeks_graded_since'`, [String(NOW - 60)]);
  await hourly();
  expect(await rows(week(w))).toEqual({ Finance: 3, Ops: 2 }); // Ana, Rex and Two; Dan and Ola
  await hourly();
  expect(await rows(week(w))).toEqual({ Finance: 3, Ops: 2 });
}, 60_000);

it('a row holding work nobody known accounts for keeps it, and gains only who was missing', async () => {
  const w = thisWeek - 5 * WEEK;
  for (const p of ['ana', 'blank']) await prompt(p, w + 60);
  await sql.run(`UPDATE pulse_classifications SET classified_at = ?`, [w + 120]);
  for (const [scope, id, count] of [['user', 'ana', 1], ['user', 'blank', 1], ['function', 'Finance', 8]] as const) {
    await sql.run(`INSERT INTO pulse_metrics (scope_type, scope_id, period_start, period_end, granularity, tier_1_count, tier_2_count, tier_3_count, event_count, computed_at)
      VALUES (?, ?, ?, ?, 'week', 0, ?, 0, ?, ?)`, [scope, id, w, w + WEEK, count, count, NOW - 7200]);
  }
  await sql.run(`INSERT INTO config (key, value) VALUES ('pulse_weeks_settling', ?)`, [`0:${NOW - 60}`]);
  await hourly();
  expect(await rows(week(w))).toEqual({ Finance: 9 });
  await hourly();
  expect(await rows(week(w))).toEqual({ Finance: 9 });
}, 60_000);

it('So What and Team coaching count someone with two logins once', async () => {
  await prompt('two', NOW - 3600, 3);
  await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at) SELECT session_id, session_id, user_id, 'otel', occurred_at FROM cowork_messages`);
  await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, computed_at, first_event_at, last_event_at, active_secs) SELECT session_id, user_id, ?, occurred_at, occurred_at, 60 FROM cowork_messages`, [NOW]);
  const since = NOW - 86400;
  const { readPromptRows } = await import('@/lib/pulse/cowork/work-groups');
  expect(JSON.stringify(await readPromptRows('all', since))).not.toContain('Legal');
  expect(await readPromptRows('all', since)).toHaveLength(1);
  const { readJobs } = await import('@/lib/pulse/cowork/so-what-finds');
  expect((await readJobs('all', since)).map(j => [j.department, Number(j.prompts)])).toEqual([['Finance', 1]]);
  const { readWorkSessions } = await import('@/lib/pulse/cowork/work-sessions');
  expect((await readWorkSessions({ since, vendor: 'all' })).map(s => s.department)).toEqual(['Finance']);
  const { getCoworkCoachingFigures } = await import('@/lib/pulse/cowork/coaching-figures');
  expect(JSON.stringify(await getCoworkCoachingFigures('all', NOW))).not.toContain('Legal');
}, 60_000);

it('the people lists and Person 360 name the department the figures use', async () => {
  for (const p of ['ana', 'rex', 'two']) await prompt(p, NOW - 3600, 3);
  await hourly();
  const { GET } = await import('@/app/api/pulse/people/route');
  const see = await (await GET(new NextRequest('http://x/api/pulse/people?list=frontier-half&vendor=all'))).json();
  expect(see.people.length).toBeGreaterThan(0);
  for (const p of see.people) expect([p.userId, p.department]).toEqual([p.userId, 'Finance']);
  const { buildUsersList } = await import('@/lib/pulse/users-list');
  const users = JSON.stringify(await buildUsersList('Finance', 'all'));
  for (const p of ['ana', 'rex', 'two']) expect(users).toContain(`"${p}"`);
  expect(users).not.toContain('Sales');
  const { getPerson360 } = await import('@/lib/pulse/person');
  for (const p of ['ana', 'rex', 'two']) expect((await getPerson360(p)).department).toBe('Finance');
}, 60_000);
