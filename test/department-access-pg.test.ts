// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Who a contributor may open or see by department, and the department named beside a person: the
// same rule as the figures (lib/pulse/department-members.ts), never opening anyone who was refused.
import { it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const session = { authenticated: true, role: 'pulse', userId: 'me-login', email: 'me@example.org', department: 'Sales' as string | null };
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ ...session })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
let n = 0;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup());

const person = (id: string, dept: string | null) =>
  sql.run(`INSERT INTO users (id, email, display_name, department, last_seen_at) VALUES (?, ?, ?, ?, ?)`, [id, `${id}@example.org`, id, dept, NOW]);
const login = (linked: string, dept: string | null, createdAt = 1000) => {
  const id = `l${++n}-${linked}`;
  return sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES (?, ?, 'x', 'pulse', ?, ?, ?)`, [id, `${id}@example.org`, dept, linked, createdAt]);
};
async function capability(user: string) {
  const id = `m${++n}`;
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', 'cowork', 'otel', ?, ?)`, [id, `s-${id}`, user, `prompt of ${user}`, NOW - 3600]);
  await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES (?, ?, 3, 'analysis', 0.9, 'test', ?)`, [id, user, NOW]);
  await sql.run(`INSERT INTO pulse_events (user_id, event_type, status, title, body, tier, cowork_message_id, detected_at, confirmed_at) VALUES (?, 'capability_creation', 'confirmed', ?, 'b', 3, ?, ?, ?)`, [user, `way of ${user}`, id, NOW - 3000, NOW - 2000]);
}
const as = (role: string, department: string | null = null) => Object.assign(session, { role, department });

beforeEach(async () => {
  as('pulse', 'Sales');
  await sql.exec(`DELETE FROM cowork_session_stats; DELETE FROM cowork_sessions; DELETE FROM pulse_events; DELETE FROM pulse_classifications; DELETE FROM cowork_messages; DELETE FROM admin_users; DELETE FROM users;`);
  await person('me', 'Sales');
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES ('me-login', 'me@example.org', 'x', 'pulse', 'Sales', 'me', 1)`);
  await person('legal', 'Sales'); await login('legal', 'Legal');   // login Legal, record Sales
  await person('sales', 'Legal'); await login('sales', 'Sales');   // login Sales, record Legal
});

it("a contributor's list of work names their department's people, not somebody whose login is elsewhere", async () => {
  await capability('legal'); await capability('sales');
  const { GET } = await import('@/app/api/pulse/me/tasks/route');
  for (const kind of ['realwork', 'capabilities']) {
    const body = await (await GET(new NextRequest(`http://x/api/pulse/me/tasks?dept=Sales&kind=${kind}`))).json();
    expect(body.items.map((i: { name: string }) => i.name)).toEqual(['sales']);
    expect(JSON.stringify(body)).not.toContain('prompt of');
  }
});

it('opens a colleague by the oldest login that names a department, and nobody refused before', async () => {
  const me = (await import('@/app/api/pulse/me/route')).GET;
  const tasks = (await import('@/app/api/pulse/me/tasks/route')).GET;
  const replies = (await import('@/app/api/pulse/reply-outcomes/route')).GET;
  const p360 = (await import('@/app/api/pulse/person/[userId]/route')).GET;
  const open = async (id: string) => [
    (await me(new NextRequest(`http://x/api/pulse/me?userId=${id}`))).status,
    (await tasks(new NextRequest(`http://x/api/pulse/me/tasks?userId=${id}`))).status,
    (await p360(new NextRequest(`http://x/api/pulse/person/${id}`), { params: Promise.resolve({ userId: id }) })).status,
    (await replies(new NextRequest(`http://x/api/pulse/reply-outcomes?surface=cowork&scope=me&userId=${id}`))).status,
  ];
  // Two logins, stored newest first, so "any row" would pick the wrong one.
  await person('two-legal', null); await login('two-legal', 'Sales', 2000); await login('two-legal', 'Legal', 1000);
  await person('two-sales', null); await login('two-sales', 'Legal', 2000); await login('two-sales', 'Sales', 1000);
  // A login with a blank department beside a matching record, alone and beside a matching login.
  await person('empty', 'Sales'); await login('empty', '');
  await person('unset', 'Sales'); await login('unset', null);
  await person('empty-two', 'Sales'); await login('empty-two', '', 1000); await login('empty-two', 'Sales', 2000);
  await person('unset-two', null); await login('unset-two', null, 1000); await login('unset-two', 'Sales', 2000);
  await person('nologin', 'Sales');
  expect(Object.fromEntries(await Promise.all(['sales', 'legal', 'two-legal', 'two-sales', 'empty', 'unset', 'empty-two', 'unset-two', 'nologin'].map(async id => [id, await open(id)])))).toEqual({
    sales: [200, 200, 200, 200], legal: [403, 403, 403, 403],
    'two-legal': [403, 403, 403, 403], 'two-sales': [200, 200, 200, 200],
    empty: [403, 403, 403, 403], unset: [403, 403, 200, 403],
    'empty-two': [403, 403, 403, 403], 'unset-two': [403, 403, 403, 403],
    nologin: [200, 403, 200, 200],
  });
});

it('confirmed capabilities count once a person, and a department named only on activity records is there', async () => {
  as('admin');
  await login('sales', 'Sales', 3000);
  await person('rex', 'Ops');
  await capability('sales'); await capability('rex');
  const { teams } = await (await (await import('@/app/api/admin/pulse/psr-baselines/route')).GET(new NextRequest('http://x/api/admin/pulse/psr-baselines'))).json();
  expect(teams.map((t: { teamId: string; confirmedCapabilities: number }) => [t.teamId, t.confirmedCapabilities])).toEqual([['Legal', 0], ['Ops', 1], ['Sales', 1]]);
});

it('names the same department beside a new way of working and a best session', async () => {
  as('admin');
  await capability('sales');
  const cio = await (await (await import('@/app/api/pulse/cio/route')).GET(new NextRequest('http://x/api/pulse/cio?fresh=1'))).json();
  expect(cio.capabilityLog.map((c: { department: string }) => c.department)).toEqual(['Sales']);
  await sql.run(`UPDATE pulse_events SET status = 'candidate', confirmed_at = NULL`);
  const caps = await (await (await import('@/app/api/pulse/capabilities/route')).GET(new NextRequest('http://x/api/pulse/capabilities'))).json();
  expect(caps.candidates.map((c: { department: string }) => c.department)).toEqual(['Sales']);
});

it('use case mining reads each prompt once, under the oldest login that names a department', async () => {
  await person('two', null); await login('two', 'Zoo', 1000); await login('two', 'Art', 2000);
  await capability('two');
  const { gatherDeptCorpora } = await import('@/lib/usecases/process-corpus');
  const corpora = await gatherDeptCorpora(NOW, 28);
  expect(corpora.filter(c => c.excerpts.some(e => e.userId === 'two')).map(c => c.department)).toEqual(['Zoo']);
  // The session judge uses the same department.
  await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at) SELECT session_id, session_id, user_id, 'otel', occurred_at FROM cowork_messages`);
  await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, computed_at, first_event_at, last_event_at) SELECT session_id, user_id, 1, occurred_at, occurred_at FROM cowork_messages`);
  const { loadWaitingSessions } = await import('@/lib/usecases/session-judge');
  const sets = ['Zoo', 'Art'].map(dept => ({ surface: 'cowork', dept, key: dept, count: 1 }));
  const waiting = await loadWaitingSessions(NOW, sets as never, true, new Set(), { room: 0 } as never);
  expect(waiting.map(w => w.dept)).toEqual(['Zoo']);
});

it('counts someone with a blank login beside one in the department, and names them to colleagues only if their record is there', async () => {
  // Blank and Sales logins: record elsewhere, none, and in Sales (named to colleagues before, so still).
  for (const [id, record] of [['away', 'Legal'], ['bare', null], ['here', 'Sales']] as const) {
    await person(id, record); await login(id, '', 1000); await login(id, 'Sales', 2000); await capability(id);
  }
  await capability('sales');
  await (await import('@/lib/config')).setConfigValue('useCasesEnabled', 'false');
  const read = async () => {
    const url = (p: string) => new NextRequest(`http://x${p}`);
    const out: Record<string, unknown> = {
      dept: await (await (await import('@/app/api/pulse/dept/[dept]/route')).GET(url('/api/pulse/dept/Sales?fresh=1'), { params: Promise.resolve({ dept: 'Sales' }) })).json(),
      tasks: await (await (await import('@/app/api/pulse/me/tasks/route')).GET(url('/api/pulse/me/tasks?dept=Sales&kind=realwork'))).json(),
      see: await (await (await import('@/app/api/pulse/people/route')).GET(url('/api/pulse/people?list=frontier-half&vendor=all'))).json(),
      users: await (await (await import('@/app/api/pulse/admin/users/route')).GET(url('/api/pulse/admin/users?dept=Sales&fresh=1'))).json(),
    };
    // The best-work boxes named these people before too, so they are not part of this.
    delete (out.dept as { frontier?: unknown }).frontier;
    const depts = await (await (await import('@/app/api/pulse/depts/route')).GET(url('/api/pulse/depts'))).json();
    return { text: JSON.stringify(out), dept: out.dept as { memberCount: number; period: { people: { active: number } } }, count: depts.depts.find((d: { department: string }) => d.department === 'Sales').member_count };
  };
  as('admin');
  const admin = await read();
  for (const id of ['away', 'bare', 'here', 'sales']) expect(admin.text).toContain(`${id}@example.org`);
  as('pulse', 'Sales');
  const colleague = await read();
  for (const id of ['away', 'bare']) expect(colleague.text).not.toMatch(new RegExp(`"${id}"|${id}@example.org`));
  for (const id of ['here', 'sales']) expect(colleague.text).toContain(`${id}@example.org`);
  expect(colleague.dept.period.people).toEqual(admin.dept.period.people);
  expect(colleague.count).toBe(admin.count);
}, 60_000);
