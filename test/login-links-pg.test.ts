// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// An account an admin added by hand belongs to the person with its email, and a department set on
// Access & Keys reaches everything that decides who may read their prompts. POSTGRES ONLY.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/audit/log', async (importActual) => ({ ...(await importActual<typeof import('@/lib/audit/log')>()), logAccess: vi.fn(async () => {}) }));

const NOW = Math.floor(Date.now() / 1000);
let sql: TestSql;
let cleanup: () => Promise<void>;
let admin: string;
let seq = 0;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const boss = await createAdminUser({ email: 'boss@corp.test', passwordHash: 'x', role: 'admin' });
  admin = (await createSession({ userId: boss.id, expiresAt: NOW + 3600 })).token;
}, 120_000);
afterAll(async () => cleanup());
beforeEach(async () => {
  await sql.exec(`DELETE FROM cowork_messages; DELETE FROM cowork_sessions; DELETE FROM department_history; DELETE FROM otel_identity_aliases; DELETE FROM admin_users WHERE email <> 'boss@corp.test'; DELETE FROM users;`);
});

const login = (id: string, email: string, department: string | null, opts: { linked?: string; at?: number; source?: string } = {}) => sql.run(
  `INSERT INTO admin_users (id, email, password_hash, role, department, department_source, linked_cowork_user_id, created_at, updated_at) VALUES (?, ?, 'x', 'pulse', ?, ?, ?, ?, 1)`,
  [id, email, department, opts.source ?? null, opts.linked ?? null, opts.at ?? 100]);
const person = (id: string, email: string, department: string | null) =>
  sql.run(`INSERT INTO users (id, email, department, first_seen_at, last_seen_at) VALUES (?, ?, ?, 1, ?)`, [id, email, department, NOW]);
const linkOf = async (id: string) => (await sql.get<{ l: string | null }>(`SELECT linked_cowork_user_id AS l FROM admin_users WHERE id = ?`, [id]))!.l;
const teamOf = async (id: string) => {
  const { personDepartment } = await import('@/lib/pulse/department-members');
  const { getTypedClient } = await import('@/lib/db/client');
  return personDepartment(await getTypedClient(), id);
};
/** Whether a manager of this department may read the person's prompts. */
const readBy = async (department: string, id: string) => {
  const { filterRowsToDepartment } = await import('@/lib/auth/content-access');
  return (await filterRowsToDepartment([{ user_id: id }], department)).length === 1;
};
const setDept = async (id: string, department: string | null) => {
  const { PATCH } = await import('@/app/api/admin/users/[id]/route');
  const res = await PATCH(new NextRequest(`http://localhost/api/admin/users/${id}`, {
    method: 'PATCH', body: JSON.stringify({ department }), headers: { 'Content-Type': 'application/json', cookie: `ccc_session=${admin}` },
  }), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return (await res.json()).user;
};
async function chatGpt(email: string) {
  seq += 1;
  const ts = new Date((NOW - 3600 + seq) * 1000).toISOString();
  const { importOpenAiFiles } = await import('@/lib/openai/sync');
  const stats = await importOpenAiFiles([[{
    event_id: `e-${seq}`, type: 'CONVERSATION_MESSAGE', timestamp: ts, actor: { type: 'ACCOUNT_USER', user_id: `acc-${email.toLowerCase()}`, user_email: email },
    message: { id: `m-${seq}`, created_at: ts, author: { type: 'user' }, content: { type: 'text', value: 'Draft a note' } }, conversation: { id: `c-${seq}`, mode: 'chat' },
  }]] as never);
  expect(stats.errors).toEqual([]);
  return (await sql.get<{ id: string }>(`SELECT id FROM users WHERE lower(email) = lower(?)`, [email]))!.id;
}

describe('an account added by hand, for somebody who only uses ChatGPT', () => {
  it('is joined to them when their first prompt arrives, whatever the capitals, and its department counts', async () => {
    await login('ana', 'ana@corp.test', 'Finance', { source: 'manual' });
    const id = await chatGpt('Ana@Corp.test');
    expect(await linkOf('ana')).toBe(id);
    expect(await teamOf(id)).toBe('Finance');
    expect(await sql.get(`SELECT department, department_source FROM users WHERE id = ?`, [id])).toEqual({ department: 'Finance', department_source: 'manual' });
  });

  it('joins somebody already here, on their next prompt', async () => {
    await person('ben', 'ben@corp.test', null);
    await login('ben-login', 'ben@corp.test', 'Sales');
    await chatGpt('ben@corp.test');
    expect(await linkOf('ben-login')).toBe('ben');
  });

  it('never changes the department somebody counts in by itself', async () => {
    await person('cy', 'cy@corp.test', 'Finance');
    await login('cy-login', 'cy@corp.test', 'Sales');
    await person('dee', 'dee@corp.test', 'Finance');
    await login('dee-login', 'dee@corp.test', null);
    await person('eve', 'eve@corp.test', null);
    await login('eve-first', 'eve.old@corp.test', 'Legal', { linked: 'eve' });
    await login('eve-login', 'eve@corp.test', 'Sales', { at: 50 });
    for (const e of ['cy', 'dee', 'eve']) await chatGpt(`${e}@corp.test`);
    expect([await linkOf('cy-login'), await linkOf('dee-login'), await linkOf('eve-login')]).toEqual([null, null, null]);
    expect([await teamOf('cy'), await teamOf('dee'), await teamOf('eve')]).toEqual(['Finance', 'Finance', 'Legal']);
  });

  it('is joined when an admin sets its department, and the old manager stops reading their prompts', async () => {
    await person('fay', 'Fay@corp.test', 'Finance');
    await login('fay-login', 'fay@corp.test', 'Finance');
    expect(await readBy('Finance', 'fay')).toBe(true);
    await setDept('fay-login', 'Sales');
    expect(await linkOf('fay-login')).toBe('fay');
    expect([await readBy('Finance', 'fay'), await readBy('Sales', 'fay')]).toEqual([false, true]);
  });

  it('is joined at once when an admin adds one for somebody already here', async () => {
    await person('gus', 'gus@corp.test', null);
    const { POST } = await import('@/app/api/admin/users/route');
    const res = await POST(new NextRequest('http://localhost/api/admin/users', {
      method: 'POST', body: JSON.stringify({ email: 'gus@corp.test', password: 'a-long-test-passphrase', role: 'manager', department: 'Legal' }),
      headers: { 'Content-Type': 'application/json', cookie: `ccc_session=${admin}` },
    }));
    expect(res.status).toBe(201);
    expect(await teamOf('gus')).toBe('Legal');
  });
});

describe('Set dept for somebody with two accounts', () => {
  it('changes every account of theirs that names one, whichever was clicked', async () => {
    await person('hal', 'hal@corp.test', 'Finance');
    await login('hal-old', 'hal@corp.test', 'Finance', { linked: 'hal', at: 100 });
    await login('hal-new', 'hal2@corp.test', 'Finance', { linked: 'hal', at: 200 });
    await login('hal-none', 'hal3@corp.test', null, { linked: 'hal', at: 300 });
    await setDept('hal-new', 'Sales');
    expect([await readBy('Finance', 'hal'), await readBy('Sales', 'hal')]).toEqual([false, true]);
    expect(await sql.all(`SELECT id, department, department_source FROM admin_users WHERE linked_cowork_user_id = 'hal' ORDER BY id`)).toEqual([
      { id: 'hal-new', department: 'Sales', department_source: 'manual' },
      { id: 'hal-none', department: null, department_source: null },
      { id: 'hal-old', department: 'Sales', department_source: 'manual' },
    ]);
  });

  it('saving the same department again changes nothing, and does not confirm one their computer sent', async () => {
    await person('ivy', 'ivy@corp.test', 'Finance');
    await login('ivy-login', 'ivy@corp.test', 'Finance', { linked: 'ivy', source: 'telemetry' });
    const user = await setDept('ivy-login', 'Finance');
    expect(user.departmentUnconfirmed).toBe(true);
    expect(await sql.get(`SELECT COUNT(*)::int AS n FROM department_history`)).toEqual({ n: 0 });
  });

  it('saving the same one confirms nothing and takes nothing, when their other account or record has another', async () => {
    await person('kit', 'kit@corp.test', 'Sales');
    await login('kit-a', 'kit@corp.test', 'Finance', { linked: 'kit', source: 'telemetry', at: 200 });
    await login('kit-b', 'kit2@corp.test', 'Sales', { linked: 'kit', at: 100 });
    await login('kit-none', 'kit3@corp.test', null, { linked: 'kit', at: 300 });
    await person('lou', 'lou@corp.test', 'Sales');
    await login('lou-a', 'lou@corp.test', 'Finance', { source: 'telemetry' });
    await person('max', 'max@corp.test', 'Finance');
    await login('max-none', 'max@corp.test', null);
    const all = () => sql.all(`SELECT id, department, department_source, linked_cowork_user_id FROM admin_users ORDER BY id`);
    const people = () => sql.all(`SELECT id, department FROM users ORDER BY id`);
    const before = [await all(), await people()];
    expect((await setDept('kit-a', 'Finance')).departmentUnconfirmed).toBe(true);
    await setDept('kit-none', null);
    await setDept('lou-a', 'Finance');
    await setDept('max-none', null);
    expect([await all(), await people()]).toEqual(before);
  });

  it('leaves their other account unconfirmed when it already has that department', async () => {
    await person('pam', 'pam@corp.test', 'Finance');
    await login('pam-a', 'pam@corp.test', 'Finance', { linked: 'pam' });
    await login('pam-b', 'pam2@corp.test', 'Sales', { linked: 'pam', source: 'telemetry', at: 200 });
    await setDept('pam-a', 'Sales');
    expect(await sql.get(`SELECT department, department_source FROM admin_users WHERE id = 'pam-b'`)).toEqual({ department: 'Sales', department_source: 'telemetry' });
    expect(await readBy('Sales', 'pam')).toBe(true);
  });

  it('lists the record an unlinked account would join, so the other account is named before saving', async () => {
    await person('quin', 'Quin@corp.test', 'Finance');
    await login('quin-a', 'quin.work@corp.test', 'Finance', { linked: 'quin' });
    await login('quin-b', 'quin@corp.test', null);
    await login('nobody', 'nobody@corp.test', 'Finance');
    const { GET } = await import('@/app/api/admin/users/route');
    const { users } = await (await GET(new NextRequest('http://localhost/api/admin/users', { headers: { cookie: `ccc_session=${admin}` } }))).json();
    const joins = Object.fromEntries(users.map((u: { id: string; joinsUserId: string | null }) => [u.id, u.joinsUserId]));
    expect([joins['quin-a'], joins['quin-b'], joins.nobody]).toEqual([null, 'quin', null]);
    await setDept('quin-b', 'Sales');
    expect(await teamOf('quin')).toBe('Sales');
  });

  it('answers with the other accounts it changed, and says so before saving', async () => {
    await person('ned', 'ned@corp.test', 'Finance');
    await login('ned-a', 'ned@corp.test', 'Finance', { linked: 'ned' });
    await login('ned-b', 'ned2@corp.test', 'Finance', { linked: 'ned', at: 200 });
    const { PATCH } = await import('@/app/api/admin/users/[id]/route');
    const res = await PATCH(new NextRequest('http://localhost/api/admin/users/ned-a', {
      method: 'PATCH', body: JSON.stringify({ department: 'Sales' }), headers: { 'Content-Type': 'application/json', cookie: `ccc_session=${admin}` },
    }), { params: Promise.resolve({ id: 'ned-a' }) });
    expect((await res.json()).others.map((o: { id: string; department: string }) => [o.id, o.department])).toEqual([['ned-b', 'Sales']]);
    const { otherAccountsNotes } = await import('@/lib/auth/department-access');
    const other = { id: 'ned-b', email: 'ned2@corp.test', department: 'Finance', createdAt: 200, role: 'pulse', roleChoice: 'pulse' };
    expect(otherAccountsNotes([other, { ...other, id: 'x', department: null }], 'Sales', null)[0]).toContain('Saving also changes their other account, ned2@corp.test, from Finance to Sales.');
    expect(otherAccountsNotes([other], 'Finance', null)).toEqual([]);
  });

  it('never joins an account whose email an admin merged into somebody else', async () => {
    await person('olga', 'olga@corp.test', 'Finance');
    await person('olga-old', 'olga.old@corp.test', 'Finance');
    await login('olga-old-login', 'olga.old@corp.test', null);
    await sql.run(`INSERT INTO otel_identity_aliases (email, user_id, conflict_id, created_by, created_at) VALUES ('olga.old@corp.test', 'olga', 'k9', 'boss@corp.test', 1)`);
    await setDept('olga-old-login', 'Sales');
    expect(await linkOf('olga-old-login')).toBeNull();
    expect(await teamOf('olga')).toBe('Finance');
  });

  it('leaves somebody else alone', async () => {
    await person('jo', 'jo@corp.test', 'Finance');
    await login('jo-login', 'jo@corp.test', 'Finance', { linked: 'jo' });
    await login('solo', 'solo@corp.test', 'Finance');
    await setDept('solo', 'Sales');
    expect(await teamOf('jo')).toBe('Finance');
  });
});

describe('two accounts made in the same second', () => {
  it('are read in the order of their own ids', async () => {
    await person('kim', 'kim@corp.test', null);
    await login('b-login', 'kim2@corp.test', 'Sales', { linked: 'kim' });
    await login('a-login', 'kim@corp.test', 'Finance', { linked: 'kim' });
    expect(await teamOf('kim')).toBe('Finance');
  });
});

describe('undoing a merge', () => {
  it('puts the second email’s account back on its own record', async () => {
    const { decideIdentityConflict } = await import('@/lib/otel/identity-conflicts');
    await person('p1', 'pat@corp.test', 'Finance');
    await person('p2', 'pat.new@corp.test', 'Sales');
    await login('pat-new', 'pat.new@corp.test', 'Sales', { linked: 'p1' });
    await login('pat', 'pat@corp.test', 'Finance', { linked: 'p1' });
    await sql.run(`INSERT INTO otel_identity_conflicts (id, installation_id, surface, product, existing_user_id, new_email, new_user_id, first_seen_at, last_seen_at, event_count, status)
      VALUES ('k', 'inst', 'cowork', 'claude', 'p1', 'pat.new@corp.test', 'p2', 1, 1, 1, 'merged')`);
    await decideIdentityConflict('k', 'undo', 'boss@corp.test');
    expect([await linkOf('pat-new'), await linkOf('pat')]).toEqual(['p2', 'p1']);
  });
});
