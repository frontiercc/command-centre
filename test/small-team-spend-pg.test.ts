// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Where one or two people spent, a department's total is near enough one person's: admins and
// managers only. It counts who spent, not how big the department is.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { clearKeptFigures } from '@/lib/kept-figures';

const session = { authenticated: true, role: 'admin', email: 'boss@team.test', userId: 'a-boss', department: null as string | null };
vi.mock('@/lib/auth/admin-auth', async (orig) => ({ ...(await orig<typeof import('@/lib/auth/admin-auth')>()), getAdminSession: async () => ({ ...session }) }));

const NOW = Math.floor(Date.now() / 1000), WEEK = 7 * 86400;
const d = new Date(NOW * 1000);
const MONDAY = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000 - ((d.getUTCDay() + 6) % 7) * 86400;
let sql: TestSql, cleanup: () => Promise<void>;
const PEOPLE: Array<[string, string, boolean]> = [['solo', 'Solo', true], ['x', 'Trio', true], ['y', 'Trio', true], ['z', 'Trio', true], ['p', 'Mostly quiet', true], ['q', 'Mostly quiet', false], ['r', 'Mostly quiet', false], ['s', 'Mostly quiet', false], ['gone', 'Elsewhere', true], ['t', 'Left behind', false], ['u', 'Left behind', false], ['v', 'Left behind', false]];

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  const metric = (scope: string, id: string, gran: string, start: number, usd: number) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, computed_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`, [scope, id, start, start + WEEK, gran, usd, NOW]);
  for (const [id, dept, spent] of PEOPLE) {
    await sql.run('INSERT INTO users (id, email, department) VALUES (?, ?, ?)', [id, `${id}@team.test`, dept]);
    if (!spent) continue;
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, cost_usd, occurred_at) VALUES (?, ?, ?, 'cowork_api_request', 'cowork', 'otel', 10, ?)`, [`c-${id}`, `s-${id}`, id, NOW]);
    await sql.run(`INSERT INTO code_assistant_meta (id, session_id, user_id, model, input_tokens, output_tokens, agent_name, query_source, occurred_at, ingested_at) VALUES (?, ?, ?, 'claude-opus-4-6', 1000000, 1000, ?, 'subagent', ?, ?)`, [`m-${id}`, `cs-${id}`, id, id === 'x' ? 'only-x' : 'shared', NOW - 60, NOW]);
    await metric('user', id, 'rolling', NOW - 30 * 86400, 5);
    await metric('user', id, 'week', MONDAY, 5);
  }
  for (const [dept, usd] of [['Solo', 5], ['Trio', 15], ['Mostly quiet', 5], ['Left behind', 5]] as const) {
    await metric('function', dept, 'rolling', NOW - 30 * 86400, usd);
    await metric('function', dept, 'week', MONDAY, usd);
  }
}, 120_000);
afterAll(async () => cleanup?.());
beforeEach(() => { session.role = 'admin'; clearKeptFigures(); });

async function page(dept: string) {
  const at = (p: string) => new NextRequest(`http://localhost/api/${p}`);
  const params = { params: Promise.resolve({ dept }) };
  const work = await (await (await import('@/app/api/pulse/dept/[dept]/route')).GET(at(`pulse/dept/${dept}`), params)).json();
  const code = await (await (await import('@/app/api/pulse/code/dept/[dept]/route')).GET(at(`pulse/code/dept/${dept}?period=week`), params)).json();
  const ways = await (await (await import('@/app/api/pulse/code/ways/route')).GET(at(`pulse/code/ways?dept=${encodeURIComponent(dept)}`))).json();
  return {
    month: work.spendThisMonth === null ? null : work.spendThisMonth.totalUsd > 0, monthHidden: work.spendHidden,
    rolling: code.metrics.spend_usd, period: code.periodWork.spendUsd?.now ?? null, trend: code.periodWork.trend.spendUsd.length > 0,
    subagents: ways.subagents.spendUsd !== null, rows: ways.subagents.rows.some((r: { spendUsd: number | null }) => r.spendUsd !== null),
  };
}

const SHOWN = { month: true, monthHidden: false, trend: true };
const HIDDEN = { month: null, monthHidden: true, rolling: null, period: null, trend: false, subagents: false, rows: false };

it('an admin sees every department\u2019s spend, subagents included', async () => {
  expect(await page('Solo')).toEqual({ ...SHOWN, rolling: 5, period: 5, subagents: true, rows: true });
});
it('a viewer sees a department\u2019s total where three people spent, and never by subagent', async () => {
  session.role = 'viewer';
  expect(await page('Trio')).toEqual({ ...SHOWN, rolling: 15, period: 15, subagents: false, rows: false });
});
it('and none where one did, however many are in the department', async () => {
  session.role = 'viewer';
  expect(await page('Solo')).toEqual(HIDDEN);
  expect(await page('Mostly quiet')).toEqual(HIDDEN);
});
it('and none where the person who spent it has moved to another department', async () => {
  session.role = 'viewer';
  expect(await page('Left behind')).toMatchObject({ rolling: null, period: null, trend: false });
});
it('no view can be taken from another to give what one person spent', async () => {
  // One person starts; two colleagues join eight weeks ago.
  for (const id of ['e1', 'e2', 'e3']) await sql.run("INSERT INTO users (id, email, department) VALUES (?, ?, 'Early')", [id, `${id}@team.test`]);
  const week = (scope: string, id: string, back: number, usd: number) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, computed_at) VALUES (?, ?, ?, ?, 'week', ?, 1, ?)`, [scope, id, MONDAY - back * WEEK, MONDAY - (back - 1) * WEEK, usd, NOW]);
  for (let back = 0; back <= 13; back++) {
    await week('user', 'e1', back, 100 + back);
    if (back <= 7) for (const id of ['e2', 'e3']) await week('user', id, back, 10);
    await week('function', 'Early', back, 100 + back + (back <= 7 ? 20 : 0));
  }
  const spend = async (period: string) => {
    const r = await (await import('@/app/api/pulse/code/dept/[dept]/route')).GET(new NextRequest(`http://localhost/api/pulse/code/dept/Early?period=${period}`), { params: Promise.resolve({ dept: 'Early' }) });
    return (await r.json()).periodWork.spendUsd;
  };
  expect(await spend('quarter')).toEqual({ now: 1531, before: 0 });
  session.role = 'viewer';
  // The same point last week is part of a week the month shows whole: a viewer gets no comparison.
  expect(await spend('week')).toEqual({ now: 120, before: null });
  expect(await spend('month')).toEqual({ now: 486, before: null });
  expect(await spend('quarter')).toBeNull();
});
it('the organisation\u2019s spend by skill and by subagent is for admins and managers', async () => {
  const org = async () => {
    const get = async (path: string, handler: Promise<{ GET: (r: NextRequest) => Promise<Response> }>) => (await (await handler).GET(new NextRequest(`http://localhost/api/${path}`))).json();
    const s = await get('pulse/code/org-summary', import('@/app/api/pulse/code/org-summary/route'));
    const w = await get('pulse/code/ways?scope=org', import('@/app/api/pulse/code/ways/route'));
    return [...s.agentLeverage, ...s.skillLeverage, ...w.subagents.rows, w.subagents].some((r: { spend_usd?: number | null; spendUsd?: number | null }) => (r.spend_usd ?? r.spendUsd ?? null) !== null);
  };
  expect(await org()).toBe(true);
  session.role = 'viewer';
  expect(await org()).toBe(false);
});
it('the list of departments carries spend for admins and managers only, in an order that says nothing', async () => {
  const all = async () => (await (await (await import('@/app/api/pulse/code/depts/route')).GET(new NextRequest('http://localhost/api/pulse/code/depts'))).json()).depts;
  const list = async () => (await all()).map((x: { department: string; spend_usd: number | null }) => [x.department, x.spend_usd]);
  expect((await list())[0]).toEqual(['Trio', 15]);
  expect((await all())[0]).toHaveProperty('input_tokens');
  session.role = 'viewer';
  expect(JSON.stringify(await all())).not.toContain('_tokens');
  expect((await all()).every((x: { cache_hit_ratio: number | null }) => x.cache_hit_ratio === null)).toBe(true);
  expect(await list()).toEqual([['Left behind', null], ['Mostly quiet', null], ['Solo', null], ['Trio', null]]);
});

it('counts the people who were in the department that week, not who is in it now', async () => {
  const WAS = MONDAY - WEEK;
  const week = (scope: string, id: string, start: number, usd: number) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, computed_at) VALUES (?, ?, ?, ?, 'week', ?, 1, ?)`, [scope, id, start, start + WEEK, usd, NOW]);
  const person = (id: string, dept: string) => sql.run('INSERT INTO users (id, email, department) VALUES (?, ?, ?)', [id, `${id}@team.test`, dept]);
  const move = (id: string, from: string, to: string, isMove = 1) => sql.run(
    `INSERT INTO department_history (id, user_id, from_department, to_department, source, is_move, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [`h-${id}`, id, from, to, isMove ? 'directory' : 'manual', isMove, MONDAY]);
  // Joined: one spent last week, two colleagues with spend of their own came on Monday (one moved by the directory, one put there by hand).
  // Unrecorded: the same, with nothing on record. Left: three spent last week, two have gone since.
  for (const [dept, elsewhere, record] of [['Joined', 'Before', true], ['Unrecorded', 'Before', false]] as const) {
    for (const i of [1, 2, 3]) { await person(`${dept}${i}`, dept); await week('user', `${dept}${i}`, WAS, 10); await week('user', `${dept}${i}`, MONDAY, 10); }
    if (record) { await move(`${dept}2`, elsewhere, dept); await move(`${dept}3`, elsewhere, dept, 0); }
    await week('function', dept, WAS, 10);
    await week('function', dept, MONDAY, 30);
  }
  for (const i of [1, 2, 3]) { await person(`Left${i}`, i === 1 ? 'Left' : 'After'); await week('user', `Left${i}`, WAS, 10); if (i > 1) await move(`Left${i}`, 'Left', 'After'); }
  await week('function', 'Left', WAS, 30);
  session.role = 'viewer';
  const spend = async (dept: string) => {
    const r = await (await import('@/app/api/pulse/code/dept/[dept]/route')).GET(new NextRequest(`http://localhost/api/pulse/code/dept/${dept}?period=week`), { params: Promise.resolve({ dept }) });
    return (await r.json()).periodWork.spendUsd;
  };
  expect(await spend('Joined')).toBeNull();
  expect(await spend('Unrecorded')).toBeNull();
  expect(await spend('Left')).toEqual({ now: 0, before: null });
});

it('holds the 30-day total back until it includes the people who joined', async () => {
  const rolling = (scope: string, id: string, usd: number) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, computed_at) VALUES (?, ?, ?, ?, 'rolling', ?, 1, ?)`, [scope, id, NOW - 30 * 86400, NOW, usd, NOW]);
  for (const i of [1, 2, 3]) { await sql.run(`INSERT INTO users (id, email, department) VALUES (?, ?, 'New')`, [`new${i}`, `new${i}@team.test`]); await rolling('user', `new${i}`, 7); }
  await rolling('function', 'New', 7); // saved before the other two came
  const { rollingSpendHidden } = await import('@/lib/pulse/team-spend');
  expect((await rollingSpendHidden('New', 'all', false, async () => 7)).total).toBe(true);
  expect((await rollingSpendHidden('New', 'all', false, async () => 21)).total).toBe(false);
});

it('counts a department\u2019s people though it was first recorded after the week', async () => {
  const WAS = MONDAY - WEEK;
  const week = (scope: string, id: string, usd: number) => sql.run(
    `INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, spend_usd, session_count, computed_at) VALUES (?, ?, ?, ?, 'week', ?, 1, ?)`, [scope, id, WAS, MONDAY, usd, NOW]);
  // Synced: four people whose department the first directory sync filled in this week.
  // Renamed: the same, but the sync replaced a name typed by hand, and the figure holds one of them only.
  for (const [dept, from, figure] of [['Synced', null, 40.4], ['Renamed', 'Rnmd', 10.1]] as const) {
    for (const i of [1, 2, 3, 4]) {
      const id = `${dept}${i}`;
      await sql.run('INSERT INTO users (id, email, department) VALUES (?, ?, ?)', [id, `${id}@team.test`, dept]);
      await sql.run(`INSERT INTO department_history (id, user_id, from_department, to_department, source, is_move, changed_at) VALUES (?, ?, ?, ?, 'directory', 0, ?)`, [`h-${id}`, id, from, dept, MONDAY]);
      await week('user', id, 10.1);
    }
    await week('function', dept, figure);
  }
  session.role = 'viewer';
  const spend = async (dept: string) => {
    const r = await (await import('@/app/api/pulse/code/dept/[dept]/route')).GET(new NextRequest(`http://localhost/api/pulse/code/dept/${dept}?period=week`), { params: Promise.resolve({ dept }) });
    return (await r.json()).periodWork.spendUsd;
  };
  expect(await spend('Synced')).toEqual({ now: 0, before: null });
  expect(await spend('Renamed')).toBeNull();
});
