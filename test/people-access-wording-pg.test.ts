// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People and access: a department saved on User Insights reaches the sign-in account, a department's
// role is counted before it is given, department sync says whose role it would change and starts
// again from a preview, and Active sessions names the role each person has now. Postgres.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const audit = vi.hoisted(() => ({ rows: [] as Array<{ resource: string; action: string; outcome: string; detail?: string }> }));
vi.mock('@/lib/audit/log', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/audit/log')>()),
  logAccess: vi.fn(async (row: (typeof audit.rows)[number]) => { audit.rows.push(row); }),
}));

const NOW = Math.floor(Date.now() / 1000);
let sql: TestSql;
let cleanup: () => Promise<void>;
let token: string;

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
}, 120_000);
afterAll(async () => cleanup?.());

beforeEach(async () => {
  audit.rows.length = 0;
  await sql.exec('DELETE FROM department_history; DELETE FROM department_roles; DELETE FROM admin_sessions; DELETE FROM admin_users; DELETE FROM users; DELETE FROM config;');
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const boss = await createAdminUser({ email: 'boss@test.local', passwordHash: 'x', role: 'admin' });
  token = (await createSession({ userId: boss.id, expiresAt: NOW + 3600 })).token;
  (await import('@/lib/auth/roles')).invalidateRoleCache();
});

const req = (url: string, method = 'GET', body?: unknown) => new NextRequest(`http://localhost${url}`, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { cookie: `ccc_session=${token}`, host: 'localhost', 'Content-Type': 'application/json' },
});

/** A person with activity and, unless `account` is false, a linked sign-in account. */
async function person(id: string, department: string | null, o: { role?: string; follow?: number; source?: string | null; account?: boolean } = {}) {
  await sql.run('INSERT INTO users (id, email, source, department, department_source, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)', [id, `${id}@test.local`, 'otel', department, o.source ?? null, NOW]);
  if (o.account === false) return;
  await login(id, id, department, o);
}
async function login(id: string, linked: string, department: string | null, o: { role?: string; follow?: number; source?: string | null; at?: number } = {}) {
  await sql.run('INSERT INTO admin_users (id, email, password_hash, role, role_from_department, department, department_source, linked_cowork_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, `${id}@test.local`, 'x', o.role ?? 'pulse', o.follow ?? 1, department, o.source ?? null, linked, o.at ?? NOW]);
}
const dept = (table: 'users' | 'admin_users', id: string) => sql.get<{ d: string | null; s: string | null }>(`SELECT department AS d, department_source AS s FROM ${table} WHERE id = ?`, [id]);
const save = async (id: string, department: string | null) =>
  (await (await import('@/app/api/users/route')).PUT(req('/api/users', 'PUT', { id, display_name: 'Name', department }))).status;

describe('a department saved on User Insights', () => {
  it.each([null, 'manual', 'directory', 'telemetry'])('reaches the linked sign-in account, whoever set it before (%s)', async (source) => {
    await person('ada', 'Ops', { source });
    expect(await save('ada', 'Sales')).toBe(200);
    expect(await dept('users', 'ada')).toEqual({ d: 'Sales', s: 'manual' });
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Sales', s: 'manual' });
    expect(await sql.all('SELECT user_id, admin_user_id, from_department AS f, to_department AS t FROM department_history'))
      .toEqual([{ user_id: 'ada', admin_user_id: 'ada', f: 'Ops', t: 'Sales' }]);
    expect(audit.rows.filter(r => r.resource === 'users' && r.action === 'WRITE')).toHaveLength(1);
  });

  it('saving only the name leaves both departments and their source alone', async () => {
    await person('ada', 'Ops', { source: 'directory' });
    await save('ada', 'Ops');
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Ops', s: 'directory' });
    expect(audit.rows).toEqual([]);
  });

  it('keeps an admin an admin, and gives no department to a second account left without one', async () => {
    await person('ada', 'Ops', { role: 'admin' });
    await login('ada-2', 'ada', null, { role: 'manager', follow: 0, at: NOW - 100 });
    await save('ada', 'Sales');
    expect(await sql.get("SELECT role, department FROM admin_users WHERE id = 'ada'")).toEqual({ role: 'admin', department: 'Sales' });
    expect(await dept('admin_users', 'ada-2')).toEqual({ d: null, s: null });
  });

  it('brings a sign-in account that differs into line, even when the saved value is the same', async () => {
    await person('ada', 'Ops');
    await sql.run("UPDATE users SET department = 'Sales', department_source = 'manual' WHERE id = 'ada'");
    await save('ada', 'Sales');
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Sales', s: 'manual' });
    expect(await sql.all('SELECT from_department AS f, to_department AS t FROM department_history')).toEqual([{ f: 'Ops', t: 'Sales' }]);
    expect(audit.rows.filter(r => r.resource === 'users')).toHaveLength(1);
    // In line now: saving again records nothing more.
    await save('ada', 'Sales');
    expect(audit.rows.filter(r => r.resource === 'users')).toHaveLength(1);
  });

  it('leaves the department alone when none is sent', async () => {
    await person('ada', 'Ops');
    await (await import('@/app/api/users/route')).PUT(req('/api/users', 'PUT', { id: 'ada', display_name: 'New name' }));
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Ops', s: null });
    expect(await dept('users', 'ada')).toEqual({ d: 'Ops', s: null });
    expect(await sql.get("SELECT display_name AS n FROM users WHERE id = 'ada'")).toEqual({ n: 'New name' });
  });

  it('one department for both leaves the name alone, and confirms one only their own computer had named', async () => {
    await person('ada', 'Finance', { source: 'telemetry' });
    await sql.run("UPDATE users SET department = 'Sales', display_name = 'Ada' WHERE id = 'ada'");
    await (await import('@/app/api/users/route')).PUT(req('/api/users', 'PUT', { id: 'ada', department: 'Finance' }));
    expect(await dept('users', 'ada')).toEqual({ d: 'Finance', s: 'manual' });
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Finance', s: 'manual' });
    expect(await sql.get("SELECT display_name AS n FROM users WHERE id = 'ada'")).toEqual({ n: 'Ada' });
  });

  it('tidies a stray space on either record, without that counting as a change', async () => {
    await person('ada', 'Sales ', { source: 'telemetry' });
    await sql.run("UPDATE users SET department = 'Sales' WHERE id = 'ada'");
    await save('ada', 'Sales');
    expect(await dept('admin_users', 'ada')).toEqual({ d: 'Sales', s: 'telemetry' });
    expect(await sql.all('SELECT * FROM department_history')).toEqual([]);
    await person('bo', 'Ops');
    await login('bo-2', 'bo', 'Ops ', { at: NOW + 5 });
    await save('bo', 'Sales');
    expect((await dept('admin_users', 'bo-2'))?.d).toBe('Sales');
  });

  it('works for someone with no sign-in account', async () => {
    await person('bo', 'Ops', { account: false });
    expect(await save('bo', null)).toBe(200);
    expect(await dept('users', 'bo')).toEqual({ d: null, s: 'manual' });
  });
});

describe('a typed department', () => {
  it('takes the spelling already in use, on all three forms, and can still be respelled by the only person in it', async () => {
    await person('one', 'Customer Success');
    await person('two', 'Ops');
    await save('two', '  customer   SUCCESS ');
    expect((await dept('admin_users', 'two'))?.d).toBe('Customer Success');
    const { PATCH } = await import('@/app/api/admin/users/[id]/route');
    await person('three', 'Ops');
    await PATCH(req('/api/admin/users/three', 'PATCH', { department: 'customer success' }), { params: Promise.resolve({ id: 'three' }) });
    expect((await dept('users', 'three'))?.d).toBe('Customer Success');
    const { POST } = await import('@/app/api/admin/users/route');
    const res = await POST(req('/api/admin/users', 'POST', { email: 'four@test.local', password: 'a-long-test-passphrase', role: 'pulse', department: 'CUSTOMER success' }));
    expect((await res.json()).user.department).toBe('Customer Success');
    await person('solo', 'legal');
    await save('solo', 'Legal');
    expect((await dept('admin_users', 'solo'))?.d).toBe('Legal');
  });
});

describe("a department's role, before it is given or taken away", () => {
  const ask = async (q: string) => {
    const res = await (await import('@/app/api/admin/roles/departments/route')).GET(req(`/api/admin/roles/departments?${q}`));
    return { status: res.status, body: await res.json() };
  };

  it('counts whose role would change, from what to what, and who waits for confirmation', async () => {
    await person('a', 'Finance');
    await person('b', 'finance ');
    await person('c', 'Finance', { source: 'telemetry' });
    await person('d', 'Finance', { role: 'viewer', follow: 0 });
    await person('e', 'Finance', { role: 'admin' });
    await person('f', 'Sales');
    expect((await ask('department=Finance&roleKey=manager')).body)
      .toEqual({ changes: [{ from: 'Pulse (Work and Developer)', to: 'Manager', people: 2 }], unconfirmed: 1 });
    // Asking changes nothing.
    expect(await sql.all('SELECT * FROM department_roles')).toEqual([]);

    const { PUT } = await import('@/app/api/admin/roles/departments/route');
    expect((await PUT(req('/api/admin/roles/departments', 'PUT', { department: 'Finance', roleKey: 'manager' }))).status).toBe(200);
    expect(audit.rows.at(-1)?.detail).toBe('department Finance -> manager (2 people change role)');
    expect((await ask('department=Finance&roleKey=manager')).body.changes).toEqual([]);
    expect((await ask('department=Finance&roleKey=')).body)
      .toEqual({ changes: [{ from: 'Manager', to: 'Pulse (Work and Developer)', people: 2 }], unconfirmed: 1 });
  });

  it('refuses Admin, and anyone who is not an admin', async () => {
    expect((await ask('department=Finance&roleKey=admin')).status).toBe(400);
    token = 'nobody';
    expect((await ask('department=Finance&roleKey=manager')).status).toBe(403);
  });
});

describe('department sync', () => {
  it('counts the people whose role would change, a confirmed department included', async () => {
    const { setDepartmentRole } = await import('@/lib/auth/roles');
    await setDepartmentRole('Leadership', 'manager');
    await person('mover', 'Ops');
    await person('claimed', 'Leadership', { source: 'telemetry' });
    await person('own', 'Ops', { role: 'viewer', follow: 0 });
    await person('kept', 'Ops', { source: 'manual' });
    const { applyDirectoryEntries } = await import('@/lib/directory/department-sync');
    const entries = ['mover', 'claimed', 'own', 'kept'].map(id => ({ emails: [`${id}@test.local`], department: 'Leadership' })) as never;
    const stats = await applyDirectoryEntries(entries, { origin: 'preview', write: false });
    expect(stats.roleChanges).toEqual([{ from: 'Pulse (Work and Developer)', to: 'Manager', people: 2 }]);
    expect(stats.manual).toBe(1);
    expect(await dept('admin_users', 'mover')).toEqual({ d: 'Ops', s: null });
  });

  it('counts the people an update set, apart from those an admin did', async () => {
    const { GET } = await import('@/app/api/admin/department-sync/route');
    const count = async () => (await (await GET(req('/api/admin/department-sync'))).json()).keptFromUpdate;
    await person('hand', 'Ops');
    await save('hand', 'Sales');
    expect(await count()).toBe(0);
    await person('old', 'Ops', { source: 'manual' });
    await login('old-account', 'hand', 'Ops', { source: 'manual' });
    await sql.run("UPDATE admin_users SET linked_cowork_user_id = NULL WHERE id = 'old-account'");
    expect(await count()).toBe(2);
  });

  it('needs a fresh Apply each time it is switched on', async () => {
    const { saveConfig, getConfigValue } = await import('@/lib/config');
    const { isDepartmentSyncActive } = await import('@/lib/directory/department-sync');
    const { POST } = await import('@/app/api/config/route');
    const set = async (v: string) => expect((await POST(req('/api/config', 'POST', { departmentSyncEnabled: v }))).status).toBe(200);
    await saveConfig({ departmentSyncEnabled: 'true', departmentSyncAppliedAt: '1700000000' });
    // Saved as it already is: still running.
    await set('true');
    expect(await isDepartmentSyncActive()).toBe(true);
    await set('false');
    expect(await getConfigValue('departmentSyncAppliedAt')).toBe('');
    await set('true');
    expect(await isDepartmentSyncActive()).toBe(false);
    // Switched off by an earlier version, which left the mark behind.
    await saveConfig({ departmentSyncEnabled: 'false', departmentSyncAppliedAt: '1700000000' });
    await set('true');
    expect(await isDepartmentSyncActive()).toBe(false);
  });
});

describe('Access & Keys', () => {
  it('Active sessions names the role each person has now, not the stored one', async () => {
    const { setDepartmentRole } = await import('@/lib/auth/roles');
    await setDepartmentRole('Leadership', 'manager');
    await person('lea', 'Leadership');
    const { createSession } = await import('@/lib/db/admin-queries');
    await createSession({ userId: 'lea', expiresAt: NOW + 3600 });
    const { sessions } = await (await (await import('@/app/api/admin/sessions/route')).GET(req('/api/admin/sessions'))).json();
    expect(sessions.find((s: { userId: string }) => s.userId === 'lea').roleName).toBe('Manager');
    expect(sessions.find((s: { isCurrent: boolean }) => s.isCurrent).roleName).toBe('Admin');
  });

  it('Add user keeps the department for a contributor or a manager', async () => {
    const { POST } = await import('@/app/api/admin/users/route');
    for (const role of ['manager', 'pulse', 'cowork', 'code', 'department']) {
      const res = await POST(req('/api/admin/users', 'POST', { email: `${role}@test.local`, password: 'a-long-test-passphrase', role, department: 'Ops' }));
      expect(res.status).toBe(201);
      const { user } = await res.json();
      expect(user).toMatchObject({ department: 'Ops', departmentUnconfirmed: false });
      // Chosen by an admin, so department sync keeps it.
      expect((await dept('admin_users', user.id))?.s).toBe('manual');
    }
  });

  it('confirming a department is written to the access log', async () => {
    await person('tel', 'Ops', { source: 'telemetry' });
    const { PATCH } = await import('@/app/api/admin/users/[id]/route');
    await PATCH(req('/api/admin/users/tel', 'PATCH', { confirmDepartment: true }), { params: Promise.resolve({ id: 'tel' }) });
    expect(audit.rows).toContainEqual(expect.objectContaining({ resource: 'admin/users', action: 'WRITE', detail: 'department confirmed: tel@test.local (Ops)' }));
  });
});

describe('a recovery code at sign-in', () => {
  it('signs in as it leaves the box, once', async () => {
    const { cleanMfaCode, mfaCodeReady } = await import('@/lib/auth/mfa-code');
    const { generateRecoveryCodes, encryptMfaPending, MFA_PENDING_COOKIE, generateTotpSecret } = await import('@/lib/auth/totp');
    const { enableTotp } = await import('@/lib/db/admin-queries');
    await person('mia', null);
    const codes = generateRecoveryCodes();
    await enableTotp('mia', generateTotpSecret(), codes.hashed);
    const typed = cleanMfaCode(codes.raw[0].toLowerCase());
    expect(typed).toBe(codes.raw[0]);
    expect(mfaCodeReady(typed)).toBe(true);
    const { POST } = await import('@/app/api/admin/mfa/verify/route');
    const verify = (code: string) => POST(new NextRequest('http://localhost/api/admin/mfa/verify', {
      method: 'POST', body: JSON.stringify({ code }), headers: { 'Content-Type': 'application/json', cookie: `${MFA_PENDING_COOKIE}=${encryptMfaPending('mia', false)}` },
    }));
    expect((await verify(typed)).status).toBe(200);
    expect((await verify(typed)).status).toBe(401);
  });
});
