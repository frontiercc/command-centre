// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A manager reads the Audit Log for their own department only, and a person is in one department by
// one rule (lib/pulse/department-members.ts): their sign-in account's, else their activity record's.
// Every source, listed or opened by id, for people whose two records disagree. Postgres.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/audit/log', async (importActual) => ({ ...(await importActual<typeof import('@/lib/audit/log')>()), logAccess: vi.fn(async () => {}) }));

const NOW = Math.floor(Date.now() / 1000);
let sql: TestSql;
let cleanup: () => Promise<void>;
const token: Record<string, string> = {};

/** id, activity record's department, sign-in accounts' departments (oldest first), and the one that counts. */
const PEOPLE: Array<[string, string | null, Array<string | null>, string | null]> = [
  ['acct-ops', 'Sales', ['Ops'], 'Ops'],
  ['acct-sales', 'Ops', ['Sales'], 'Sales'],
  ['no-account', 'Ops', [], 'Ops'],
  ['blank-account', 'Ops', [''], 'Ops'],
  ['two-accounts', 'Ops', ['Sales', 'Ops'], 'Sales'],
  ['nowhere', null, [null], null],
];

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  for (const [name, role, department] of [['admin', 'admin', null], ['Ops', 'manager', 'Ops'], ['Sales', 'manager', 'Sales']] as const) {
    const u = await createAdminUser({ email: `m-${name}@test.local`.toLowerCase(), passwordHash: 'x', role, department });
    token[name] = (await createSession({ userId: u.id, expiresAt: NOW + 3600 })).token;
  }
  // An account in Ops whose activity has never been seen.
  await createAdminUser({ email: 'no-record@test.local', passwordHash: 'x', role: 'pulse', department: 'Ops' });
  for (const [id, record, accounts] of PEOPLE) {
    await sql.run('INSERT INTO users (id, email, department) VALUES (?, ?, ?)', [id, `${id}@test.local`, record]);
    for (const [i, d] of accounts.entries()) {
      await sql.run("INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES (?, ?, 'x', 'pulse', ?, ?, ?)", [`${id}-${i}`, `${id}-${i}@test.local`, d, id, NOW + i]);
    }
    await sql.run("INSERT INTO compliance_events (id, user_id, event_type, surface, content_preview, occurred_at) VALUES (?, ?, 'signed_in', 'admin', 'feed', ?)", [`feed:${id}`, id, NOW - 10]);
    for (const surface of ['cowork', 'chat']) {
      await sql.run("INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', ?, 'otel', 'p', 'p', ?)", [`${surface}:${id}`, `s-${surface}:${id}`, id, surface, NOW - 10]);
    }
    await sql.run("INSERT INTO cowork_skill_invocations (id, user_id, session_id, skill_name, occurred_at) VALUES (?, ?, 's', 'skill', ?)", [`skill:${id}`, id, NOW - 10]);
    await sql.run("INSERT INTO cowork_mcp_invocations (id, user_id, session_id, mcp_server, mcp_tool, occurred_at) VALUES (?, ?, 's', 'crm', 'read', ?)", [`mcp:${id}`, id, NOW - 10]);
    await sql.run("INSERT INTO agent_actions (id, user_id, surface, source, session_id, occurred_at, tool_name, outcome) VALUES (?, ?, 'code', 'otel', ?, ?, 'Bash', 'succeeded')", [`act:${id}`, id, `s-act:${id}`, NOW - 10]);
  }
  await sql.run("INSERT INTO compliance_events (id, user_id, event_type, surface, occurred_at) VALUES ('feed:nobody', NULL, 'signed_in', 'admin', ?)", [NOW - 10]);
}, 120_000);
afterAll(async () => cleanup?.());

const req = (url: string, who: string) => new NextRequest(`http://localhost${url}`, { headers: { cookie: `ccc_session=${token[who]}`, host: 'localhost' } });
const events = async (q: string, who: string) => (await import('@/app/api/events/route')).GET(req(`/api/events?${q}`, who));
const members = (dept: string) => PEOPLE.filter(p => p[3] === dept).map(p => p[0]).sort();

describe.each(['Ops', 'Sales'])('a manager of %s', (dept) => {
  it.each(['feed', 'cowork', 'chat', 'skill', 'mcp'])('is listed only their own people’s records: %s', async (source) => {
    const rows: Array<{ id: string; department: string | null }> = await (await events('limit=500', dept)).json();
    // Each record once, under the department that counts, whatever the person's other account says.
    const seen = rows.filter(r => r.id.startsWith(`${source}:`));
    expect(seen.map(r => r.id.split(':')[1]).sort()).toEqual(members(dept));
    expect(seen.map(r => r.department)).toEqual(seen.map(() => dept));
  });

  it('cannot open another department’s activity-feed record by its id, nor one with no person', async () => {
    for (const [id, , , counts] of PEOPLE) {
      expect((await events(`id=feed:${id}`, dept)).status, id).toBe(counts === dept ? 200 : 404);
      expect((await events(`id=feed:${id}`, 'admin')).status, id).toBe(200);
    }
    expect((await events('id=feed:nobody', dept)).status).toBe(404);
    expect((await events('id=feed:nobody', 'admin')).status).toBe(200);
  });

  it('opens only their own people’s conversations, and finds only their agent actions', async () => {
    const cowork = await import('@/app/api/cowork/messages/route');
    const chat = await import('@/app/api/chat/thread/route');
    const opened = { cowork: [] as string[], chat: [] as string[] };
    for (const [id] of PEOPLE) {
      if ((await (await cowork.GET(req(`/api/cowork/messages?sessionId=s-cowork:${id}`, dept))).json()).messages.length) opened.cowork.push(id);
      if ((await (await chat.GET(req(`/api/chat/thread?conversationId=s-chat:${id}`, dept))).json()).messages.length) opened.chat.push(id);
    }
    expect(opened.cowork.sort()).toEqual(members(dept));
    expect(opened.chat.sort()).toEqual(members(dept));
    const actions = await (await (await import('@/app/api/audit/agent-actions/route')).GET(req('/api/audit/agent-actions', dept))).json();
    expect(actions.sessions.map((s: { userId: string }) => s.userId).sort()).toEqual(members(dept));
  });

  it('gets each person’s department in the picker by the same rule', async () => {
    const list: Array<{ id: string; department: string | null }> = await (await (await import('@/app/api/users/route')).GET(req('/api/users?all=true', dept))).json();
    expect(Object.fromEntries(list.map(p => [p.id, p.department]))).toEqual(Object.fromEntries(PEOPLE.map(p => [p[0], p[3]])));
  });
});

it.each(['', 'source=otel&', 'surface=cowork&', 'source=chat&', 'source=cowork&'])('an admin sees every record once, with its department, and a page is never short (%s)', async (filter) => {
  const read = async (q: string): Promise<Array<{ id: string; department: string | null }>> => (await (await events(`${filter}${q}`, 'admin')).json()).filter((r: { id: string }) => r.id !== 'feed:nobody');
  const rows = await read('limit=500');
  expect(rows.length).toBeGreaterThan(0);
  expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
  for (const r of rows) expect(r.department, r.id).toBe(PEOPLE.find(p => p[0] === r.id.split(':')[1])![3]);
  if (filter === 'source=chat&') expect((await read(`limit=${PEOPLE.length}`)).length).toBe(PEOPLE.length);
});

describe('Developer Pulse Team Coaching and So What', () => {
  beforeAll(async () => {
    for (const [id] of PEOPLE) {
      for (let i = 0; i < (id === 'acct-ops' ? 40 : 6); i++) {
        const s = `code-${id}-${i}`;
        await sql.run('INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, active_secs, commit_count, computed_at) VALUES (?, ?, ?, ?, 600, 1, ?)', [s, id, NOW - 4000, NOW - 3000, NOW]);
        await sql.run("INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, classified_at) VALUES (?, ?, 'feature', 2, 0.9, 'test', 'classified', ?)", [s, id, NOW]);
      }
    }
  });
  it('count and name each person in one team only', async () => {
    const coaching = await (await import('@/lib/pulse/code/coaching-figures')).getCoachingFigures('all', NOW);
    const groups = await (await import('@/lib/pulse/code/output-groups')).getOutputGroups('all', NOW);
    for (const dept of ['Ops', 'Sales']) {
      const team = coaching.teams.find(t => t.department === dept)!;
      expect(team.people, dept).toBe(members(dept).length);
      expect(team.sessions, dept).toBe(members(dept).length * 6 + (dept === 'Ops' ? 34 : 0));
      expect(JSON.stringify(team).includes('two-accounts'), dept).toBe(dept === 'Sales');
      expect(groups.find(g => g.department === dept)?.people, dept).toBe(members(dept).length);
    }
    // With the person who is not in it, Ops would be large enough to be named here.
    const finds = await (await import('@/lib/pulse/code/so-what-finds')).getFinds('all', () => false, NOW);
    expect(finds.keyPeople.map(k => k.department)).toEqual([]);
  });
});

it('the activity feed shows each person once, with the department that counts', async () => {
  const { getComplianceEvents, getComplianceEventById } = await import('@/lib/db/queries');
  const rows = (await getComplianceEvents({ limit: 500 })).filter(r => r.id !== 'feed:nobody');
  expect(rows).toHaveLength(PEOPLE.length);
  for (const [id, , , counts] of PEOPLE) {
    expect(rows.find(r => r.id === `feed:${id}`)?.department, id).toBe(counts);
    expect((await getComplianceEventById(`feed:${id}`))?.department, id).toBe(counts);
  }
});
