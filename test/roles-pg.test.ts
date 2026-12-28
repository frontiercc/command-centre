// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Editable roles end to end on Postgres (migration 0075, lib/auth/roles.ts):
// real accounts and sessions, nothing in lib/auth mocked.
//  - the built-in roles are seeded with nothing switched off;
//  - a role started from Manager with prompt text off still opens the Audit
//    Log, with every prompt's text withheld, and cannot search by content;
//  - a switched-off page refuses its API; the rest stay open;
//  - a department's role reaches people who follow their department, never
//    someone given their own role, never an admin; a department is never Admin;
//  - deleting a custom role returns its people to its starting role;
//  - a page added beyond the starting role opens and works as for a Manager,
//    while the starting role's own pages keep their own scope.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/audit/log', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/audit/log')>();
  return { ...actual, logAccess: vi.fn(async () => {}) };
});

let sql: TestSql;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
}, 120_000);
afterAll(async () => cleanup?.());

async function account(email: string, role: string, department: string | null, opts: { follow?: boolean } = {}) {
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const user = await createAdminUser({ email, passwordHash: 'x', role: role as never, department, followDepartment: opts.follow });
  const s = await createSession({ userId: user.id, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
  return { id: user.id, token: s.token };
}

const req = (url: string, token: string) =>
  new NextRequest(`http://localhost${url}`, { headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });

describe('editable roles', () => {
  it('seeds the six built-in roles with nothing switched off', async () => {
    const rows = await sql.all<{ key: string; base: string; built_in: number; nav_off: string }>(
      `SELECT key, base, built_in, nav_off::text AS nav_off FROM roles ORDER BY key`);
    expect(rows.map(r => r.key)).toEqual(['admin', 'code', 'cowork', 'manager', 'pulse', 'viewer']);
    for (const r of rows) {
      expect(r.base).toBe(r.key);
      expect(r.built_in).toBe(1);
      expect(r.nav_off).toBe('[]');
    }
  });

  it('a manager-based role without prompt text sees Audit Log rows with the text withheld', async () => {
    const { createRole, setAccountRole, invalidateRoleCache } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'Team lead', base: 'manager', off: ['prompts', 'dashboard'] });
    const lead = await account('lead@test.local', 'manager', 'Sales');
    await setAccountRole(lead.id, role.key);
    invalidateRoleCache();

    await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-sales', 'dev@test.local', 'Sales')`);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at)
      VALUES ('m1', 's1', 'u-sales', 'cowork_user_message', 'cowork', 'otel', 'secret plan', 'secret plan in full', ?)`, [Math.floor(Date.now() / 1000)]);

    const session = await import('@/app/api/admin/session/route');
    const me = await (await session.GET(req('/api/admin/session', lead.token))).json();
    expect(me.user.role).toBe('manager');
    expect(me.user.roleKey).toBe(role.key);
    expect(me.user.navOff).toEqual(['dashboard', 'prompts']);

    const events = await import('@/app/api/events/route');
    const list = await events.GET(req('/api/events?source=otel', lead.token));
    expect(list.status).toBe(200);
    const rows = await list.json();
    const row = rows.find((r: { id: string }) => r.id === 'm1');
    expect(row.content_preview).toBeNull();
    expect(row.text_withheld).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('secret plan');

    // Searching the content would reveal it a word at a time: ignored.
    const searched = await (await events.GET(req('/api/events?source=otel&search=secret', lead.token))).json();
    expect(searched.map((r: { id: string }) => r.id)).toContain('m1');

    const messages = await import('@/app/api/cowork/messages/route');
    const thread = await (await messages.GET(req('/api/cowork/messages?sessionId=s1', lead.token))).json();
    expect(thread.messages[0].content_full).toBeNull();
    expect(thread.messages[0].text_withheld).toBe(true);

    // The switched-off Dashboard refuses its API; Alerts stays open.
    const dashboard = await import('@/app/api/dashboard/route');
    expect((await dashboard.GET(req('/api/dashboard', lead.token))).status).toBe(403);
    const alerts = await import('@/app/api/alerts/count/route');
    expect((await alerts.GET(req('/api/alerts/count', lead.token))).status).toBe(200);

    // A plain manager still reads the text.
    const plain = await account('manager@test.local', 'manager', 'Sales');
    const plainRows = await (await events.GET(req('/api/events?source=otel', plain.token))).json();
    expect(plainRows.find((r: { id: string }) => r.id === 'm1').content_preview).toContain('secret plan');
  });

  it('switching a page off on a built-in role applies to everyone with it, and admin cannot be edited', async () => {
    const { updateRole, RoleError, invalidateRoleCache } = await import('@/lib/auth/roles');
    const viewer = await account('viewer@test.local', 'viewer', null);
    const alerts = await import('@/app/api/alerts/count/route');
    expect((await alerts.GET(req('/api/alerts/count', viewer.token))).status).toBe(200);
    await updateRole('viewer', { off: ['alerts', 'audit'] }); // audit is not a Viewer page: dropped
    invalidateRoleCache();
    // This route has always answered a refused role with 401.
    expect([401, 403]).toContain((await alerts.GET(req('/api/alerts/count', viewer.token))).status);
    const stored = await sql.get<{ nav_off: string }>(`SELECT nav_off::text AS nav_off FROM roles WHERE key = 'viewer'`);
    expect(stored?.nav_off).toBe('["alerts"]');
    await updateRole('viewer', { off: [] });
    await expect(updateRole('admin', { off: ['dashboard'] })).rejects.toBeInstanceOf(RoleError);
  });

  it('a department role reaches people who follow their department, never own roles or admins', async () => {
    const { createRole, setDepartmentRole, deleteRole, resolveAccess, RoleError, invalidateRoleCache } = await import('@/lib/auth/roles');
    const analyst = await createRole({ name: 'Analyst', base: 'viewer', off: ['reports'] });
    await setDepartmentRole('Finance', analyst.key);
    await expect(setDepartmentRole('Finance', 'admin')).rejects.toBeInstanceOf(RoleError);
    invalidateRoleCache();

    // Telemetry creates accounts that follow their department.
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department) VALUES ('t1', 'tel@test.local', '__otel_pending__', 'pulse', 'Finance')`);
    const tel = await sql.get<{ role: string; custom_role: string | null; role_from_department: number; department: string; department_source: string | null }>(
      `SELECT role, custom_role, role_from_department, department, department_source FROM admin_users WHERE id = 't1'`);
    expect(tel?.role_from_department).toBe(1);
    expect((await resolveAccess(tel!)).key).toBe(analyst.key);
    expect((await resolveAccess(tel!)).base).toBe('viewer');

    // Someone an admin gave a role keeps it; an admin stays admin.
    expect((await resolveAccess({ role: 'manager', role_from_department: 0, department: 'Finance', department_source: null })).key).toBe('manager');
    expect((await resolveAccess({ role: 'admin', role_from_department: 1, department: 'Finance', department_source: null })).key).toBe('admin');
    // Another department: their own role.
    expect((await resolveAccess({ role: 'pulse', role_from_department: 1, department: 'Sales', department_source: null })).key).toBe('pulse');

    // Deleting the role: the department loses it, its people return to their own role.
    await deleteRole(analyst.key);
    invalidateRoleCache();
    expect((await resolveAccess(tel!)).key).toBe('pulse');
    expect(await sql.get(`SELECT 1 FROM department_roles WHERE department = 'Finance'`)).toBeUndefined();
  });

  it('deleting a custom role returns its people to its starting role', async () => {
    const { createRole, setAccountRole, deleteRole, resolveAccess, invalidateRoleCache } = await import('@/lib/auth/roles');
    const r = await createRole({ name: 'Reviewer', base: 'manager', off: ['finops.overview'] });
    const a = await account('reviewer@test.local', 'viewer', 'Ops');
    expect(await setAccountRole(a.id, r.key)).toBe('manager');
    await deleteRole(r.key);
    invalidateRoleCache();
    const row = await sql.get<{ role: string; custom_role: string | null; role_from_department: number, department_source: null; department: string }>(
      `SELECT role, custom_role, role_from_department, department FROM admin_users WHERE id = ?`, [a.id]);
    expect(row?.custom_role).toBeNull();
    expect((await resolveAccess(row!)).key).toBe('manager');
  });

  it('refuses duplicate names, Admin as a starting role, and deleting a built-in role', async () => {
    const { createRole, deleteRole, RoleError } = await import('@/lib/auth/roles');
    await createRole({ name: 'Ops lead', base: 'pulse' });
    await expect(createRole({ name: 'ops LEAD', base: 'pulse' })).rejects.toMatchObject({ code: 'name_taken' });
    await expect(createRole({ name: 'Boss', base: 'admin' })).rejects.toBeInstanceOf(RoleError);
    await expect(deleteRole('manager')).rejects.toBeInstanceOf(RoleError);
  });

  it('a page added beyond the starting role opens, and works as it does for a Manager', async () => {
    const { updateRole, invalidateRoleCache } = await import('@/lib/auth/roles');
    const viewer = await account('viewer2@test.local', 'viewer', 'Sales');
    const member = await account('member2@test.local', 'pulse', 'Sales');
    const events = await import('@/app/api/events/route');
    const dashboard = await import('@/app/api/dashboard/route');
    expect((await events.GET(req('/api/events?source=otel', viewer.token))).status).toBe(403);
    expect((await dashboard.GET(req('/api/dashboard', member.token))).status).toBe(403);

    // Viewer gains the Audit Log (not prompt text); Pulse gains the Dashboard.
    await updateRole('viewer', { extra: ['audit'] });
    await updateRole('pulse', { extra: ['dashboard', 'no.such.page'] });
    invalidateRoleCache();
    const list = await events.GET(req('/api/events?source=otel', viewer.token));
    expect(list.status).toBe(200);
    const row = (await list.json()).find((r: { id: string }) => r.id === 'm1');
    // Same department rule as a manager, and no prompt text without its tick.
    expect(row.text_withheld).toBe(true);
    expect((await dashboard.GET(req('/api/dashboard', member.token))).status).toBe(200);

    const stored = await sql.get<{ nav_extra: string }>(`SELECT nav_extra::text AS nav_extra FROM roles WHERE key = 'pulse'`);
    expect(stored?.nav_extra).toBe('["dashboard"]');

    const session = await import('@/app/api/admin/session/route');
    const me = await (await session.GET(req('/api/admin/session', member.token))).json();
    expect(me.user.role).toBe('pulse');
    expect(me.user.navPages).toContain('dashboard');
    expect(me.user.navPages).toContain('pulse.me');

    await updateRole('viewer', { extra: [] });
    await updateRole('pulse', { extra: [] });
    invalidateRoleCache();
    expect((await dashboard.GET(req('/api/dashboard', member.token))).status).toBe(403);
  });

  it('without prompt text, an AI reply and an agent action\'s command are withheld too, and a command cannot be searched for', async () => {
    const { createRole, setAccountRole } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'No text', base: 'manager', off: ['prompts'] });
    const lead = await account('notext@test.local', 'manager', 'Ops');
    await setAccountRole(lead.id, role.key);
    const plain = await account('opsmanager@test.local', 'manager', 'Ops');
    const now = Math.floor(Date.now() / 1000);
    await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-ops', 'ops@test.local', 'Ops')`);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, pii_verdict_reason, occurred_at)
      VALUES ('o1', 's-ops', 'u-ops', 'code_user_message', 'code', 'otel', 'zebra question', 'zebra question', 'zebra is a name', ?),
             ('o2', 's-ops', 'u-ops', 'cowork_assistant_message', 'code', 'otel', 'zebra answer', NULL, NULL, ?)`, [now - 20, now - 19]);
    await sql.run(`INSERT INTO agent_actions (id, user_id, surface, source, session_id, occurred_at, tool_name, command, reason, outcome)
      VALUES ('a1', 'u-ops', 'code', 'otel', 's-ops', ?, 'Bash', 'rm zebra.txt', 'zebra tidy', 'succeeded')`, [now - 10]);

    const events = await import('@/app/api/events/route');
    const messages = await import('@/app/api/cowork/messages/route');
    const actions = await import('@/app/api/audit/agent-actions/route');
    const read = async (token: string) => [
      await (await events.GET(req('/api/events', token))).json(),
      await (await events.GET(req('/api/events?source=code', token))).json(),
      await (await messages.GET(req('/api/cowork/messages?sessionId=s-ops', token))).json(),
      await (await actions.GET(req('/api/audit/agent-actions', token))).json(),
    ];
    for (const body of await read(lead.token)) expect(JSON.stringify(body)).not.toContain('zebra');
    for (const body of await read(plain.token)) expect(JSON.stringify(body)).toContain('zebra');

    const find = async (token: string, q: string) => (await (await actions.GET(req(`/api/audit/agent-actions?${q}`, token))).json()).sessions.length;
    expect(await find(plain.token, 'command=zebra')).toBe(1);
    expect(await find(plain.token, 'machine=zebra')).toBe(1);
    expect(await find(lead.token, 'command=zebra')).toBe(0);
    expect(await find(lead.token, 'machine=zebra')).toBe(0);
    expect(await find(lead.token, 'command=Bash')).toBe(1);
  });

  it('without prompt text, alerts lose their quote and AI reasoning, and AI summaries of the work still show', async () => {
    const { createRole, setAccountRole } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'Summaries only', base: 'manager', off: ['prompts'] });
    const lead = await account('summaries@test.local', 'manager', 'Care');
    await setAccountRole(lead.id, role.key);
    const plain = await account('caremanager@test.local', 'manager', 'Care');
    await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-care', 'care@test.local', 'Care')`);
    await sql.run(`INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, raw_evidence, generated_at)
      VALUES ('al1', 'u-care', 'policy', 'high', 'Personal data', 'A card number', ?, ?),
             ('al2', 'u-care', 'intent', 'high', 'Risky request', 'They typed walrus', ?, ?)`,
      [JSON.stringify({ evidence: 'walrus quote' }), Math.floor(Date.now() / 1000), JSON.stringify({ ai_assessment: 'walrus reasoning' }), Math.floor(Date.now() / 1000)]);
    const { GET } = await import('@/app/api/alerts/route');
    expect(JSON.stringify(await (await GET(req('/api/alerts', plain.token))).json())).toContain('walrus');
    const hidden = JSON.stringify(await (await GET(req('/api/alerts', lead.token))).json());
    expect(hidden).toContain('Personal data');
    expect(hidden).not.toContain('walrus');

    const { getAdminSession } = await import('@/lib/auth/admin-auth');
    const { promptTextVisibleFor, summariesVisibleFor } = await import('@/lib/auth/content-access');
    const session = await getAdminSession(req('/', lead.token));
    expect([...await promptTextVisibleFor(session, ['u-care', 'u-ops'])]).toEqual([]);
    expect([...await summariesVisibleFor(session, ['u-care', 'u-ops'])]).toEqual(['u-care']);
  });

  it('Admin → Developer Pulse opens for managers and a role given it, without its settings', async () => {
    const { createRole, setAccountRole } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'Engineering lead', base: 'code', extra: ['admin.code'] });
    const lead = await account('eng.lead@test.local', 'code', 'Ops');
    await setAccountRole(lead.id, role.key);
    const without = await account('dev@test.local', 'code', 'Ops');
    const rates = await import('@/app/api/pulse/code/rates/route');
    const health = await import('@/app/api/pulse/code/health/route');
    const classifier = await import('@/app/api/pulse/code/classifier/route');
    const change = (method: string, token: string) => new NextRequest('http://localhost/api/pulse/code/rates', { method, body: '{}', headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });
    for (const [name, GET] of Object.entries({ rates: rates.GET, health: health.GET, classifier: classifier.GET, github: (await import('@/app/api/pulse/code/github/route')).GET })) {
      expect((await GET(req(`/api/pulse/code/${name}`, lead.token))).status, name).toBe(200);
      expect((await GET(req(`/api/pulse/code/${name}`, without.token))).status, name).toBe(403);
    }
    expect((await rates.PUT(change('PUT', lead.token))).status).toBe(403);
    expect((await classifier.POST(change('POST', lead.token))).status).toBe(403);
    const { rolePages } = await import('@/lib/auth/nav-catalogue');
    for (const base of ['viewer', 'pulse', 'cowork', 'code']) expect(rolePages(base)).not.toContain('admin.code');
    for (const page of ['admin.pulse', 'admin.code']) expect(rolePages('manager')).toContain(page);
  });

  it('So What, Team Coaching and the board pack follow their own ticks', async () => {
    const { createRole, setAccountRole } = await import('@/lib/auth/roles');
    const role = await createRole({ name: 'No planning', base: 'manager', off: ['pulse.sowhat', 'pulse.coaching', 'code.sowhat', 'code.coaching', 'boardpack'] });
    const lead = await account('noplanning@test.local', 'manager', 'Ops');
    await setAccountRole(lead.id, role.key);
    for (const [path, route] of [
      ['/api/pulse/so-what', await import('@/app/api/pulse/so-what/route')],
      ['/api/pulse/coaching', await import('@/app/api/pulse/coaching/route')],
      ['/api/pulse/code/so-what', await import('@/app/api/pulse/code/so-what/route')],
      ['/api/pulse/code/coaching', await import('@/app/api/pulse/code/coaching/route')],
      ['/api/pulse/board-pack', await import('@/app/api/pulse/board-pack/route')],
    ] as const) expect((await route.GET(req(path, lead.token))).status, path).toBe(403);
  });

  it('figures kept for one role are never served to another', async () => {
    const { roleCacheKey } = await import('@/lib/auth/nav-access');
    const { rolePages } = await import('@/lib/auth/nav-catalogue');
    const as = (off: string[]) => roleCacheKey({ authenticated: true, role: 'manager', access: { key: 'k', name: 'k', base: 'manager', off, pages: rolePages('manager', off) } });
    expect(as([])).not.toBe(as(['prompts']));
    expect(as([])).not.toBe(as(['finops.overview']));
    expect(as([])).toBe(as([]));
  });

  describe('whose figures a page opens', () => {
    const people = async () => {
      await sql.run(`INSERT INTO users (id, email, department) VALUES ('p-hr', 'hr.person@test.local', 'HR'), ('p-sales', 'sales.person@test.local', 'Sales') ON CONFLICT DO NOTHING`);
    };
    /** Signs in someone in Sales with a role made for the test. */
    const signIn = async (name: string, base: string, off: string[], extra: string[]) => {
      const { createRole, setAccountRole } = await import('@/lib/auth/roles');
      const role = await createRole({ name, base, off, extra });
      const a = await account(`${name.toLowerCase().replace(/\W+/g, '-')}@test.local`, base, 'Sales');
      await setAccountRole(a.id, role.key);
      return a.token;
    };
    const personal = async () => ({
      '/api/pulse/me?': (await import('@/app/api/pulse/me/route')).GET,
      '/api/pulse/me/tasks?': (await import('@/app/api/pulse/me/tasks/route')).GET,
      '/api/pulse/reply-outcomes?surface=cowork&scope=me&': (await import('@/app/api/pulse/reply-outcomes/route')).GET,
      '/api/pulse/skill-exchange?': (await import('@/app/api/pulse/skill-exchange/route')).GET,
      '/api/pulse/user-prefs?': (await import('@/app/api/pulse/user-prefs/route')).GET,
    });

    it('an added My Pulse is the person\'s own page, never a colleague\'s', async () => {
      await people();
      const token = await signIn('Own pulse', 'code', [], ['pulse.me']);
      for (const [url, GET] of Object.entries(await personal())) {
        expect((await GET(req(`${url}userId=p-hr`, token))).status, url).toBe(403);
        expect((await GET(req(`${url}userId=p-sales`, token))).status, url).toBe(403);
      }
      const { GET } = await import('@/app/api/pulse/me/route');
      expect((await GET(req('/api/pulse/me', token))).status).toBe(200);
    });

    it('an added My Pulse never lets someone enter the value only a manager may', async () => {
      const { createRole, setAccountRole } = await import('@/lib/auth/roles');
      const role = await createRole({ name: 'Own items', base: 'code', extra: ['pulse.me'] });
      const me = await account('own.items@test.local', 'code', 'Sales');
      await setAccountRole(me.id, role.key);
      await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-own-items', 'own.items@test.local', 'Sales')`);
      await sql.run(`INSERT INTO pulse_events (id, user_id, event_type, tier, title, detected_at, status) VALUES (990001, 'u-own-items', 'capability_creation', 3, 'New capability', ?, 'candidate')`, [Math.floor(Date.now() / 1000)]);
      const { PATCH } = await import('@/app/api/pulse/capabilities/route');
      const res = await PATCH(new NextRequest('http://localhost/api/pulse/capabilities', {
        method: 'PATCH', headers: { cookie: `ccc_session=${me.token}`, host: 'localhost' },
        body: JSON.stringify({ id: 990001, action: 'confirm', value: { valueType: 'cost_avoidance', valueAmount: 50000, valuePeriod: 'monthly', valueBasis: 'a guess' } }),
      }));
      expect(res.status).toBe(200);
      const [row] = await sql.all<{ status: string; value_amount: number | null }>(`SELECT status, value_amount FROM pulse_events WHERE id = 990001`);
      expect(row).toMatchObject({ status: 'confirmed', value_amount: null });
    });

    it('an added My Developer Pulse is the person\'s own page too', async () => {
      await people();
      const token = await signIn('Own code', 'cowork', [], ['code.me']);
      const { GET } = await import('@/app/api/pulse/code/me/route');
      expect((await GET(req('/api/pulse/code/me?userId=p-hr', token))).status).toBe(403);
      expect((await GET(req('/api/pulse/code/me', token))).status).toBe(200);
    });

    it('switching Users off closes every colleague, and leaves the person\'s own page', async () => {
      await people();
      const token = await signIn('No users', 'manager', ['pulse.users', 'code.users', 'admin.pulse'], []);
      for (const [url, GET] of Object.entries(await personal())) expect((await GET(req(`${url}userId=p-hr`, token))).status, url).toBe(403);
      const code = await import('@/app/api/pulse/code/me/route');
      expect((await code.GET(req('/api/pulse/code/me?userId=p-hr', token))).status).toBe(403);
      const p360 = await import('@/app/api/pulse/person/[userId]/route');
      expect((await p360.GET(req('/api/pulse/person/p-hr', token), { params: Promise.resolve({ userId: 'p-hr' }) })).status).toBe(403);
      const me = await import('@/app/api/pulse/me/route');
      expect((await me.GET(req('/api/pulse/me', token))).status).toBe(200);
    });

    it('a viewer given Users sees the colleague asked for, never their own figures under that name', async () => {
      await people();
      const { GET } = await import('@/app/api/pulse/me/route');
      const given = await signIn('Viewer users', 'viewer', [], ['pulse.users']);
      const res = await GET(req('/api/pulse/me?userId=p-hr', given));
      expect(res.status).toBe(200);
      expect((await res.json()).userId).toBe('p-hr');
      const plain = await account('plain.viewer@test.local', 'viewer', 'Sales');
      expect((await GET(req('/api/pulse/me?userId=p-hr', plain.token))).status).toBe(403);
    });

    it('a briefing can only be made from the page that shows it', async () => {
      const { POST } = await import('@/app/api/pulse/briefing/route');
      const token = await signIn('Briefings', 'cowork', [], ['code.me']);
      for (const body of [{ type: 'cio' }, { type: 'all_users' }, { type: 'dept', dept: 'HR' }, { type: 'user', userId: 'p-hr' }]) {
        const r = new NextRequest('http://localhost/api/pulse/briefing', { method: 'POST', body: JSON.stringify(body), headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });
        expect((await POST(r)).status, body.type).toBe(403);
      }
    });
  });

  it('a department\'s role reaches everyone in it, however the department was typed', async () => {
    const { setDepartmentRole, resolveAccess, listRoles, listDepartments } = await import('@/lib/auth/roles');
    await account('legal1@test.local', 'pulse', 'Legal', { follow: true });
    await account('legal2@test.local', 'pulse', ' legal ', { follow: true });
    await setDepartmentRole('LEGAL', 'viewer');
    await setDepartmentRole('Legal', 'manager');
    for (const department of ['Legal', ' legal ', 'LEGAL']) expect((await resolveAccess({ role: 'pulse', role_from_department: 1, department, department_source: null })).key).toBe('manager');
    expect(await sql.all(`SELECT 1 FROM department_roles WHERE lower(department) = 'legal'`)).toHaveLength(1);
    expect((await listDepartments()).filter(d => d.toLowerCase() === 'legal')).toHaveLength(1);
    const before = (await listRoles()).find(r => r.key === 'manager')!;
    await setDepartmentRole('legal', null);
    expect(before.people - (await listRoles()).find(r => r.key === 'manager')!.people).toBe(2);
  });
});
