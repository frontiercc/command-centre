// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A department only the person's own telemetry has sent never gives them that
// department's role, end to end on Postgres: telemetry in, "forgot password"
// and reset, sign in, and the role stays their own until the directory or an
// admin confirms the department (lib/auth/roles.ts, migration 0077).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const mail = vi.hoisted(() => ({ links: [] as string[] }));
vi.mock('@/lib/email/smtp', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/email/smtp')>()),
  isSmtpConfigured: vi.fn(async () => true),
  sendPasswordResetEmail: vi.fn(async (_to: string, url: string) => { mail.links.push(url); }),
}));
vi.mock('@/lib/audit/log', async (importActual) => ({ ...(await importActual<typeof import('@/lib/audit/log')>()), logAccess: vi.fn(async () => {}) }));

const NOW = Math.floor(Date.now() / 1000);
const PASSWORD = 'a-long-test-passphrase';
let sql: TestSql;
let cleanup: () => Promise<void>;
let adminToken: string;

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
  const { saveConfig } = await import('@/lib/config');
  await saveConfig({ digestHubUrl: 'https://hub.test.local' });
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  // An activated account on the email domain, which "forgot password" needs.
  const boss = await createAdminUser({ email: 'boss@test.local', passwordHash: 'x', role: 'admin' });
  adminToken = (await createSession({ userId: boss.id, expiresAt: NOW + 3600 })).token;
  const { setDepartmentRole } = await import('@/lib/auth/roles');
  await setDepartmentRole('Leadership', 'manager');
}, 120_000);
afterAll(async () => cleanup?.());

const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
async function telemetry(product: 'claude-code' | 'cowork', email: string, department: string | null) {
  const body = { resourceLogs: [{
    resource: { attributes: [attr('service.name', product), attr('user.email', email), attr('user.id', `inst-${email}`), ...(department ? [attr('department', department)] : [])] },
    scopeLogs: [{ logRecords: [{ timeUnixNano: `${NOW}000000000`, body: { stringValue: 'x' }, attributes: [attr('event.name', 'user_prompt'), attr('session.id', `s-${email}`), attr('prompt', 'hello'), attr('event.sequence', '1')] }] }],
  }] };
  const res = product === 'cowork'
    ? await (await import('@/lib/otel/cowork-receiver')).processOtlpLogs(body as never)
    : await (await import('@/lib/otel/code-receiver')).processCodeOtlpLogs(body as never);
  expect(res.errors).toEqual([]);
}

let ip = 0;
const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, {
  method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.0.0.${++ip}` },
});
/** Switches on their own sign-in from the emailed link, then signs in. */
async function activateAndSignIn(email: string): Promise<string> {
  mail.links.length = 0;
  await (await import('@/app/api/admin/forgot-password/route')).POST(post('/api/admin/forgot-password', { email }));
  expect(mail.links).toHaveLength(1);
  const token = mail.links[0].split('/').pop()!;
  expect((await (await import('@/app/api/admin/reset-password/route')).POST(post('/api/admin/reset-password', { token, password: PASSWORD }))).status).toBe(200);
  const res = await (await import('@/app/api/admin/login/route')).POST(post('/api/admin/login', { email, password: PASSWORD }));
  expect(res.status).toBe(200);
  return res.cookies.get('ccc_session')!.value;
}
const get = (url: string, token: string) => new NextRequest(`http://localhost${url}`, { headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });
const roleOf = async (token: string) => (await (await (await import('@/app/api/admin/session/route')).GET(get('/api/admin/session', token))).json()).user.role;
const auditLog = async (token: string) => (await (await import('@/app/api/events/route')).GET(get('/api/events', token))).status;
const account = (email: string) => sql.get<{ id: string; role: string; department: string | null; department_source: string | null }>(
  'SELECT id, role, department, department_source FROM admin_users WHERE email = ?', [email]);
async function patch(email: string, body: unknown) {
  const { id } = (await account(email))!;
  const res = await (await import('@/app/api/admin/users/[id]/route')).PATCH(new NextRequest(`http://localhost/api/admin/users/${id}`, {
    method: 'PATCH', body: JSON.stringify(body), headers: { cookie: `ccc_session=${adminToken}`, host: 'localhost', 'Content-Type': 'application/json' },
  }), { params: Promise.resolve({ id }) });
  expect(res.status).toBe(200);
  return (await res.json()).user;
}
const managers = async () => (await (await import('@/lib/auth/roles')).listRoles()).find(r => r.key === 'manager')!.people;

describe('a department sent by telemetry', () => {
  it('gives no role to someone who switches on their own sign-in, until the directory confirms it', async () => {
    await telemetry('claude-code', 'ada@test.local', 'Leadership');
    expect(await account('ada@test.local')).toMatchObject({ role: 'pulse', department: 'Leadership', department_source: 'telemetry' });
    const token = await activateAndSignIn('ada@test.local');
    expect(await roleOf(token)).toBe('pulse');
    expect(await auditLog(token)).toBe(403);
    expect(await managers()).toBe(0);
    // More telemetry changes nothing.
    await telemetry('claude-code', 'ada@test.local', 'Leadership');
    expect(await roleOf(token)).toBe('pulse');

    const { applyDirectoryEntries } = await import('@/lib/directory/department-sync');
    await applyDirectoryEntries([{ emails: ['ada@test.local'], department: 'Leadership' } as never], { origin: 'daily', write: true });
    expect((await account('ada@test.local'))?.department_source).toBe('directory');
    expect(await roleOf(token)).toBe('manager');
    expect(await auditLog(token)).toBe(200);
    expect(await managers()).toBe(1);
  });

  it('is corrected by a directory that says otherwise', async () => {
    await telemetry('cowork', 'cy@test.local', 'Leadership');
    const token = await activateAndSignIn('cy@test.local');
    const { applyDirectoryEntries } = await import('@/lib/directory/department-sync');
    await applyDirectoryEntries([{ emails: ['cy@test.local'], department: 'Sales' } as never], { origin: 'daily', write: true });
    expect(await account('cy@test.local')).toMatchObject({ department: 'Sales', department_source: 'directory' });
    expect(await roleOf(token)).toBe('pulse');
  });

  it('is not confirmed by saving the same department or by Return to directory, and is by an admin confirming it', async () => {
    await telemetry('cowork', 'ben@test.local', 'Leadership');
    const token = await activateAndSignIn('ben@test.local');
    expect(await roleOf(token)).toBe('pulse');

    expect(await patch('ben@test.local', { department: 'Leadership' })).toMatchObject({ departmentUnconfirmed: true, roleChoice: 'department' });
    const { id } = (await account('ben@test.local'))!;
    const { recordManualDepartment, returnToDirectory } = await import('@/lib/directory/department-sync');
    // The monitored person's department set by hand and returned: the login account's is still only telemetry's.
    await recordManualDepartment({ userIds: [id], from: 'Leadership', to: 'Sales' });
    await returnToDirectory({ userIds: [id], adminUserId: id });
    expect((await account('ben@test.local'))?.department_source).toBe('telemetry');
    expect(await roleOf(token)).toBe('pulse');

    expect(await patch('ben@test.local', { confirmDepartment: true })).toMatchObject({ departmentUnconfirmed: false, roleChoice: 'department' });
    expect(await account('ben@test.local')).toMatchObject({ role: 'pulse', department_source: null });
    expect(await roleOf(token)).toBe('manager');
    expect(await auditLog(token)).toBe(200);
  });

  it('is replaced by a department an admin sets, which counts', async () => {
    await telemetry('claude-code', 'dot@test.local', 'Sales');
    const token = await activateAndSignIn('dot@test.local');
    await patch('dot@test.local', { department: 'Leadership' });
    expect((await account('dot@test.local'))?.department_source).toBe('manual');
    expect(await roleOf(token)).toBe('manager');
  });

  it('asks for confirmation whatever the role, since until then the department gives nothing', async () => {
    await telemetry('claude-code', 'fay@test.local', 'Warehouse');
    expect(await patch('fay@test.local', { department: 'Warehouse' })).toMatchObject({ departmentUnconfirmed: true });
    // Made a manager while only their own computer has named the department: no one's prompts yet.
    expect(await patch('fay@test.local', { role: 'manager' })).toMatchObject({ departmentUnconfirmed: true });
    const token = await activateAndSignIn('fay@test.local');
    expect(await roleOf(token)).toBe('manager');
    expect(await auditLog(token)).toBe(403);
    expect(await patch('fay@test.local', { confirmDepartment: true })).toMatchObject({ departmentUnconfirmed: false, role: 'manager' });
    expect(await auditLog(token)).toBe(200);
  });

  it('asks for confirmation when a role given prompts by its ticks would read that department', async () => {
    const { createRole } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'Reader', base: 'pulse', extra: ['audit', 'prompts'] });
    await telemetry('claude-code', 'gus@test.local', 'Warehouse');
    expect(await patch('gus@test.local', { role: role.key })).toMatchObject({ departmentUnconfirmed: true });
    const token = await activateAndSignIn('gus@test.local');
    expect(await auditLog(token)).toBe(403);
    await patch('gus@test.local', { confirmDepartment: true });
    expect(await auditLog(token)).toBe(200);
  });

  it('opens none of that team’s pages, for a contributor or a manager, until it is confirmed', async () => {
    await telemetry('claude-code', 'hal@test.local', 'Treasury');
    await telemetry('claude-code', 'ivy@test.local', 'Treasury');
    const token = await activateAndSignIn('hal@test.local');
    const params = { params: Promise.resolve({ dept: 'Treasury' }) };
    const open = async (path: string, handler: unknown) => (await (handler as (r: NextRequest, p: unknown) => Promise<Response>)(get(path, token), params)).status;
    const teamPages = async () => ({
      work: await open('/api/pulse/dept/Treasury', (await import('@/app/api/pulse/dept/[dept]/route')).GET),
      workList: await open('/api/pulse/depts', (await import('@/app/api/pulse/depts/route')).GET),
      code: await open('/api/pulse/code/dept/Treasury', (await import('@/app/api/pulse/code/dept/[dept]/route')).GET),
      codeList: await open('/api/pulse/code/depts', (await import('@/app/api/pulse/code/depts/route')).GET),
      codeUsers: await open('/api/pulse/code/users', (await import('@/app/api/pulse/code/users/route')).GET),
      ways: await open('/api/pulse/code/ways?dept=Treasury', (await import('@/app/api/pulse/code/ways/route')).GET),
      tasks: await open('/api/pulse/me/tasks?dept=Treasury&kind=analysis', (await import('@/app/api/pulse/me/tasks/route')).GET),
    });
    expect(Object.entries(await teamPages()).filter(([, s]) => s < 400)).toEqual([]);
    // Their own page still opens.
    expect(await open('/api/pulse/me', (await import('@/app/api/pulse/me/route')).GET)).toBe(200);

    const managerPages = async () => ({
      coaching: await open('/api/pulse/coaching', (await import('@/app/api/pulse/coaching/route')).GET),
      codeCoaching: await open('/api/pulse/code/coaching', (await import('@/app/api/pulse/code/coaching/route')).GET),
      hiring: await open('/api/pulse/so-what?department=Treasury&ask=backfill', (await import('@/app/api/pulse/so-what/route')).GET),
      codeHiring: await open('/api/pulse/code/so-what?department=Treasury&ask=backfill', (await import('@/app/api/pulse/code/so-what/route')).GET),
      boardPack: await open('/api/pulse/board-pack', (await import('@/app/api/pulse/board-pack/route')).GET),
    });
    await patch('hal@test.local', { role: 'manager' });
    expect(Object.entries(await managerPages()).filter(([, s]) => s < 400)).toEqual([]);

    await patch('hal@test.local', { confirmDepartment: true });
    expect(Object.entries(await managerPages()).filter(([, s]) => s !== 200)).toEqual([]);
    await patch('hal@test.local', { role: 'pulse' });
    expect(Object.entries(await teamPages()).filter(([k, s]) => s !== 200 && k !== 'tasks')).toEqual([]);
  });

  it('a department an admin cleared by hand stays theirs when more telemetry arrives', async () => {
    await telemetry('cowork', 'mo@test.local', null);
    await sql.run(`UPDATE users SET department = NULL, department_source = 'manual' WHERE email = 'mo@test.local'`);
    await telemetry('cowork', 'mo@test.local', null);
    expect(await sql.get(`SELECT department AS d, department_source AS s FROM users WHERE email = 'mo@test.local'`)).toEqual({ d: null, s: 'manual' });
  });

  it('is not marked when telemetry sends none', async () => {
    await telemetry('claude-code', 'eve@test.local', null);
    expect(await account('eve@test.local')).toMatchObject({ department: null, department_source: null });
  });

  it('is not confirmed by choosing to follow the department: that is its own step', async () => {
    await telemetry('claude-code', 'jan@test.local', 'Leadership');
    expect(await patch('jan@test.local', { role: 'department' })).toMatchObject({ departmentUnconfirmed: true, roleName: 'Pulse (Work and Developer)' });
    expect(await patch('jan@test.local', { confirmDepartment: true })).toMatchObject({ departmentUnconfirmed: false, roleName: 'Manager' });
  });

  it('opens no Board entry kept to that department, until it is confirmed', async () => {
    await telemetry('claude-code', 'kay@test.local', 'Vault');
    await sql.run(`INSERT INTO skill_library_entries (id, type, name, description, department, is_published) VALUES (9001, 'skill', 'vault-only', 'x', 'Vault', 1)`);
    const token = await activateAndSignIn('kay@test.local');
    const open = async () => (await (await import('@/app/api/library/[id]/route')).GET(get('/api/library/9001', token), { params: Promise.resolve({ id: '9001' }) })).status;
    expect(await open()).toBe(404);
    // Someone already known with no department cannot name one either.
    await telemetry('claude-code', 'lou@test.local', null);
    await telemetry('claude-code', 'lou@test.local', 'Vault');
    const lou = await activateAndSignIn('lou@test.local');
    expect((await (await import('@/app/api/library/[id]/route')).GET(get('/api/library/9001', lou), { params: Promise.resolve({ id: '9001' }) })).status).toBe(404);
    await patch('kay@test.local', { confirmDepartment: true });
    expect(await open()).toBe(200);
  });

  it('migration 0077 marks the accounts telemetry created before, and no others', async () => {
    const add = async (id: string, department: string | null, source: string | null, linked: string | null) => {
      if (linked) await sql.run('INSERT INTO users (id, email) VALUES (?, ?) ON CONFLICT DO NOTHING', [linked, `${linked}@old.test.local`]);
      await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, department_source, linked_cowork_user_id) VALUES (?, ?, '__otel_pending__', 'pulse', ?, ?, ?)`,
        [id, `${id}@old.test.local`, department, source, linked]);
    };
    await add('m-tel', 'Leadership', null, 'm-tel');
    await add('m-person-only', 'Leadership', null, 'm-person-only'); // only the monitored person was edited
    await add('m-edited', 'Leadership', null, 'm-edited');           // set by hand, then returned to the directory
    await add('m-dir', 'Leadership', 'directory', 'm-dir');
    await add('m-used', 'Leadership', null, 'm-used');                // has signed in: nobody using the Hub loses a page
    await sql.run(`UPDATE admin_users SET last_login_at = 5, sso_enabled = 1 WHERE id = 'm-used'`);
    await add('m-hand', 'Leadership', null, 'm-other');               // created by an admin, linked afterwards
    await add('m-nodept', null, null, 'm-nodept');
    await add('m-import', 'Leadership', null, 'm-import');           // loaded by an admin before they sent anything
    await sql.run(`UPDATE admin_users SET role = 'cowork' WHERE id = 'm-import'`); // as the import route writes it (checked below)
    await sql.run(`UPDATE users SET department = 'Leadership' WHERE id = 'm-tel'`);
    await add('m-relinked', 'Leadership', null, 'm-relinked');       // telemetry's, linked to someone else since
    await sql.run(`UPDATE admin_users SET linked_cowork_user_id = 'm-dir' WHERE id = 'm-relinked'`);
    await sql.run(`INSERT INTO department_history (id, user_id, admin_user_id, from_department, to_department, source, changed_at) VALUES
      ('h1', 'm-edited', 'm-edited', 'Sales', 'Leadership', 'manual', ?), ('h2', 'm-person-only', NULL, 'Leadership', 'Sales', 'manual', ?)`, [NOW, NOW]);

    const file = readFileSync(path.join(process.cwd(), 'lib/db/migrations-pg/0077_unconfirmed_departments_and_old_reports.sql'), 'utf8');
    await sql.exec(file);
    await sql.exec(file);
    const rows = await sql.all<{ id: string; s: string | null }>(`SELECT id, department_source AS s FROM admin_users WHERE id LIKE 'm-%' ORDER BY id`);
    expect(await sql.get(`SELECT department_source AS s FROM users WHERE id = 'm-tel'`)).toEqual({ s: 'telemetry' });
    expect(Object.fromEntries(rows.map(r => [r.id, r.s]))).toEqual({
      'm-dir': 'directory', 'm-edited': null, 'm-hand': null, 'm-import': null, 'm-nodept': null, 'm-person-only': 'telemetry', 'm-relinked': 'telemetry', 'm-tel': 'telemetry', 'm-used': null,
    });
  });

  it('migration 0082: a department already set counts as set by hand, and only a new person from then on is unconfirmed', async () => {
    const add = async (id: string, department: string | null, source: string | null) => {
      await sql.run('INSERT INTO users (id, email, department, department_source) VALUES (?, ?, ?, ?)', [id, `${id}@old.test.local`, department, source]);
      await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, department_source, linked_cowork_user_id) VALUES (?, ?, '__otel_pending__', 'pulse', ?, ?, ?)`,
        [id, `${id}@old.test.local`, department, source, id]);
    };
    await add('n-older', 'Leadership', null);       // set by hand before the Hub kept a record
    await add('n-marked', 'Sales', 'telemetry');    // marked by 0077 on a Hub already on 1.10.2 to 1.10.4
    await add('n-manual', 'Finance', 'manual');
    await add('n-dir', 'Legal', 'directory');
    await add('n-none', null, null);
    // The directory set one of the two records and telemetry reached the other first: both stay the directory's to update.
    await add('d-login', 'Legal', 'directory');
    await sql.run(`UPDATE users SET department = 'Sales', department_source = 'telemetry' WHERE id = 'd-login'`);
    await add('d-record', 'Legal', 'directory');
    await sql.run(`UPDATE admin_users SET department = 'Sales', department_source = 'telemetry', linked_cowork_user_id = NULL, email = 'D-Record@old.test.local' WHERE id = 'd-record'`);

    // The update as a Hub on 1.10.1 or older runs it: both, one after the other. Twice, to show repeating is safe.
    const run = async (name: string) => sql.exec(readFileSync(path.join(process.cwd(), 'lib/db/migrations-pg', name), 'utf8'));
    for (let i = 0; i < 2; i++) {
      await run('0077_unconfirmed_departments_and_old_reports.sql');
      await run('0082_departments_already_set.sql');
    }
    const want = [
      { id: 'n-dir', d: 'Legal', s: 'directory' }, { id: 'n-manual', d: 'Finance', s: 'manual' }, { id: 'n-marked', d: 'Sales', s: 'manual' },
      { id: 'n-none', d: null, s: null }, { id: 'n-older', d: 'Leadership', s: 'manual' },
    ];
    for (const table of ['admin_users', 'users']) {
      expect(await sql.all(`SELECT id, department AS d, department_source AS s FROM ${table} WHERE id LIKE 'n-%' ORDER BY id`)).toEqual(want);
    }
    expect(await sql.get(`SELECT count(*)::int AS n FROM admin_users WHERE department_source = 'telemetry'`)).toEqual({ n: 0 });
    const both = (id: string) => sql.get(`SELECT a.department_source AS login, u.department_source AS record FROM admin_users a JOIN users u ON u.id = a.id WHERE a.id = ?`, [id]);
    expect(await both('d-login')).toEqual({ login: 'directory', record: null });
    expect(await both('d-record')).toEqual({ login: null, record: 'directory' });

    // More telemetry from someone already set changes nothing; a new person's own claim still opens nothing.
    await telemetry('claude-code', 'n-older@old.test.local', 'Sales');
    expect(await account('n-older@old.test.local')).toMatchObject({ department: 'Leadership', department_source: 'manual' });
    await telemetry('claude-code', 'brand-new@test.local', 'Leadership');
    expect(await account('brand-new@test.local')).toMatchObject({ department: 'Leadership', department_source: 'telemetry' });
  });
});

describe('people an admin loads by CSV', () => {
  it('are created as the migration expects, with a department that counts', async () => {
    const res = await (await import('@/app/api/admin/otel-prepopulate/route')).POST(new NextRequest('http://localhost/api/admin/otel-prepopulate', {
      method: 'POST', body: JSON.stringify({ users: [{ email: 'csv@test.local', display_name: 'Csv', department: 'Leadership' }] }),
      headers: { cookie: `ccc_session=${adminToken}`, host: 'localhost', 'Content-Type': 'application/json' },
    }));
    expect(res.status).toBe(200);
    expect(await account('csv@test.local')).toMatchObject({ role: 'cowork', department: 'Leadership', department_source: null });
  });
});

describe('saved reports from before spend was held back', () => {
  it('one with a person beside a dollar amount becomes admins and managers only, and no other does', async () => {
    await sql.run(`INSERT INTO users (id, email, display_name) VALUES ('r1', 'rae.stone@test.local', 'Rae Stone')`);
    const add = (id: string, md: string) => sql.run(`INSERT INTO reports (id, report_type, period_start, period_end, content_md, manager_only) VALUES (?, 'governance', '2026-01-01', '2026-01-31', ?, 0)`, [id, md]);
    await add('names-spend', '# Report\n\nRae Stone, spent $212.40 in a day.\n\nEnd.');
    await add('email-spend', 'Alert: rae.stone@test.local went over with USD 90.');
    await add('apart', 'Rae Stone reviewed this.\n\nThe organisation spent $4,000.'); // next to each other: held back to be safe
    await add('far', 'Rae Stone reviewed this.\n\nMore words.\n\nThe organisation spent $4,000.');
    await add('other-word', 'Raed Stoneman spent $10.');
    await add('heading', '### Rae Stone\n\nSpent 212 USD on Tuesday.');
    await add('italic', '_Rae Stone_ spent 90 dollars.');
    await add('plain', 'Nothing to report.');
    await sql.exec(readFileSync(path.join(process.cwd(), 'lib/db/migrations-pg/0077_unconfirmed_departments_and_old_reports.sql'), 'utf8'));
    const rows = await sql.all<{ id: string }>(`SELECT id FROM reports WHERE manager_only = 1 ORDER BY id`);
    expect(rows.map(r => r.id)).toEqual(['apart', 'email-spend', 'heading', 'italic', 'names-spend']);
  });
});
