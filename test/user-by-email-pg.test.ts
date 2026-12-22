// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A person is found by email whatever the capitals, everywhere the hub looks one up, and no
// lookup adds a second record for someone already here.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const session = vi.hoisted(() => ({ authenticated: true, role: 'admin', userId: 'a-ana', email: 'ana@t.local', displayName: 'Ana' }));
vi.mock('@/lib/auth/admin-auth', async importOriginal => ({ ...(await importOriginal<object>()), getAdminSession: async () => session, requireAdmin: async () => session }));
vi.mock('@/lib/usecases/tracker', async importOriginal => ({ ...(await importOriginal<object>()), bootstrapUseCase: async () => undefined }));

let sql: TestSql;
let cleanup: () => Promise<void>;
let client: Awaited<ReturnType<typeof import('@/lib/db/client').getTypedClient>>;
let userIdByEmail: typeof import('@/lib/db/user-by-email').userIdByEmail;

const post = (path: string, body: unknown) => new NextRequest(`http://localhost${path}`, { method: 'POST', body: JSON.stringify(body) });
const addUser = (id: string, email: string, lastSeen: number | null = 1) => sql.run('INSERT INTO users (id, email, last_seen_at) VALUES (?, ?, ?)', [id, email, lastSeen]);
const userIds = async () => (await sql.all<{ id: string }>('SELECT id FROM users ORDER BY id')).map(r => r.id);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  client = await (await import('@/lib/db/client')).getTypedClient();
  ({ userIdByEmail } = await import('@/lib/db/user-by-email'));
});
afterAll(async () => { vi.unstubAllGlobals(); await cleanup(); });
beforeEach(async () => {
  await sql.exec('DELETE FROM pulse_baselines; DELETE FROM analytics_snapshots; DELETE FROM skill_library_entries; DELETE FROM admin_users; DELETE FROM users;');
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role) VALUES ('a-ana', 'ana@t.local', 'x', 'admin')`);
});

describe('userIdByEmail', () => {
  it('ignores capitals on either side, and matches nothing but the same address', async () => {
    await addUser('ana', 'Ana@T.local');
    await addUser('dana', 'dana@t.local');
    expect(await userIdByEmail(client, 'ana@t.local')).toBe('ana');
    expect(await userIdByEmail(client, 'ANA@t.LOCAL')).toBe('ana');
    expect(await userIdByEmail(client, 'DANA@t.local')).toBe('dana');
    expect(await userIdByEmail(client, 'an_@t.local')).toBeNull();
    expect(await userIdByEmail(client, '%')).toBeNull();
    expect(await userIdByEmail(client, 'na@t.local')).toBeNull();
  });
  it('with two spellings stored, always takes the same one: linked, else lower case, else seen last', async () => {
    const all = async () => new Set(await Promise.all(['ana@t.local', 'Ana@t.local', 'ANa@t.local'].map(e => userIdByEmail(client, e))));
    await addUser('capital', 'Ana@t.local', 50);
    await addUser('never', 'ANa@t.local', null);
    expect(await all()).toEqual(new Set(['capital']));
    await addUser('small', 'ana@t.local', 10);
    expect(await all()).toEqual(new Set(['small']));
    // A link from somebody else's account does not count.
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, linked_cowork_user_id) VALUES ('a-ben', 'ben@t.local', 'x', 'pulse', 'never')`);
    expect(await all()).toEqual(new Set(['small']));
    await sql.run(`UPDATE admin_users SET linked_cowork_user_id = 'capital' WHERE id = 'a-ana'`);
    expect(await all()).toEqual(new Set(['capital']));
  });
});

describe('everywhere a person is looked up by email', () => {
  it('their own record, and the one their telemetry goes to, are the same', async () => {
    const { ownUserId } = await import('@/lib/auth/own-user');
    const { lookupOtelUserId } = await import('@/lib/otel/resolve-user');
    await addUser('capital', 'Ana@t.local', 50);
    expect(await ownUserId(session)).toBe('capital');
    expect(await lookupOtelUserId(client, 'ANA@t.local', 'machine')).toBe('capital');
    await addUser('small', 'ana@t.local', 10);
    expect(await ownUserId(session)).toBe('small');
    expect(await lookupOtelUserId(client, 'ANA@t.local', 'machine')).toBe('small');
    await sql.run(`UPDATE admin_users SET linked_cowork_user_id = 'capital' WHERE id = 'a-ana'`);
    expect(await ownUserId(session)).toBe('capital');
    expect(await lookupOtelUserId(client, 'ana@t.local', 'machine')).toBe('capital');
  });

  it('telemetry, chat and Anthropic limits land on the same record when two spellings are stored', async () => {
    const { resolveOtelUser } = await import('@/lib/otel/resolve-user');
    const { resolveUserByEmail } = await import('@/lib/compliance/chat-sync');
    const { userIdsByEmail } = await import('@/lib/finance/spend-review');
    await addUser('capital', 'Ana@t.local');
    await addUser('small', 'ana@t.local', 99);
    await sql.run(`UPDATE admin_users SET linked_cowork_user_id = 'capital' WHERE id = 'a-ana'`);
    const seen = await resolveOtelUser(client, { email: 'ana@t.local', installationId: 'machine', displayName: 'Ana', department: null, surface: 'cowork', nowS: 100, eventCount: 1 });
    expect(seen).toEqual({ userId: 'capital', existing: true, created: false });
    expect(await resolveUserByEmail(client, 'ANA@t.local', 'new-id', 100)).toBe('capital');
    expect((await userIdsByEmail(['ana@T.local'])).get('ana@t.local')).toBe('capital');
    expect(await userIds()).toEqual(['capital', 'small']);
  });

  it('the Claude chat sync uses the record already here', async () => {
    const { resolveUserByEmail } = await import('@/lib/compliance/chat-sync');
    await addUser('ana', 'Ana@t.local');
    expect(await resolveUserByEmail(client, 'ana@T.local', 'new-id', 99)).toBe('ana');
    expect(await userIds()).toEqual(['ana']);
  });

  it('adding people ahead of time skips someone already here', async () => {
    const { POST } = await import('@/app/api/admin/otel-prepopulate/route');
    await addUser('ana', 'Ana@t.local');
    const res = await POST(post('/api/admin/otel-prepopulate', { users: [{ email: 'ana@t.local' }, { email: 'New@t.local' }] }));
    expect(await res.json()).toEqual({ created: 1, skipped: 1 });
    expect((await sql.all<{ email: string }>('SELECT email FROM users ORDER BY email')).map(r => r.email).sort()).toEqual(['Ana@t.local', 'new@t.local']);
  });

  it('a saved baseline is recorded against the admin\u2019s own record', async () => {
    const { POST } = await import('@/app/api/admin/pulse/psr-baselines/route');
    await addUser('ana', 'Ana@t.local');
    expect((await POST(post('/api/admin/pulse/psr-baselines', { teamId: 'Sales', baselineProcessCount: 4 }))).status).toBe(200);
    expect(await sql.get('SELECT set_by FROM pulse_baselines')).toEqual({ set_by: 'ana' });
    expect(await userIds()).toEqual(['ana']);
  });

  it('a downloaded skill is credited to the admin\u2019s own record', async () => {
    const { createUseCase } = await import('@/lib/usecases/queries');
    const { upsertGeneratedDraft } = await import('@/lib/usecases/skill-draft-store');
    const { applyFirstDownloadEffects } = await import('@/lib/usecases/skill-publish');
    await addUser('ana', 'Ana@t.local');
    const uc = await createUseCase({ title: 'Weekly pack', status: 'confirmed', departments: ['Sales'], skills: [] });
    const draft = await upsertGeneratedDraft(uc.id, { name: 'weekly-pack', description: 'd', body: '## Purpose\nx', ownerQuestions: [], citations: {}, thin: false },
      { prompts: 1, distinctPrompts: 1, people: 1, sessions: 1, days: 1, followUps: 1, weeksSpanned: 1, unreadableSessions: 0, firstAt: 1, lastAt: 2 }, 'm', 1000);
    await applyFirstDownloadEffects(uc, draft, session, 5000);
    expect(await sql.get(`SELECT author_user_id FROM skill_library_entries WHERE name = 'weekly-pack'`)).toEqual({ author_user_id: 'ana' });
    expect(await userIds()).toEqual(['ana']);
  });

  it('the Analytics API\u2019s figures go to the record already here', async () => {
    const { setConfigValue } = await import('@/lib/config');
    const { ingestAnalyticsSnapshots } = await import('@/lib/anthropic/analytics');
    await setConfigValue('anthropicAnalyticsApiKey', 'test-key');
    await setConfigValue('analyticsLastDate', new Date(Date.now() - 4 * 86400_000).toISOString().slice(0, 10));
    vi.stubGlobal('fetch', async (url: string) => Response.json({
      data: String(url).includes('/users') ? [{ user: { id: 'api-id', email_address: 'ana@t.local' }, chat_metrics: { message_count: 7 } }] : [], next_page: null,
    }));
    await addUser('ana', 'Ana@t.local');
    expect((await ingestAnalyticsSnapshots()).snapshotsUpserted).toBe(1);
    expect(await sql.all('SELECT user_id, messages_sent FROM analytics_snapshots')).toEqual([{ user_id: 'ana', messages_sent: 7 }]);
    expect(await userIds()).toEqual(['ana']);

    // The linked record is the API's own id, and a second record holds the API's spelling.
    await sql.exec(`DELETE FROM analytics_snapshots; DELETE FROM users;`);
    await addUser('api-id', 'Ana@t.local');
    await addUser('other', 'ana@t.local');
    await sql.run(`UPDATE admin_users SET linked_cowork_user_id = 'api-id' WHERE id = 'a-ana'`);
    await setConfigValue('analyticsLastDate', new Date(Date.now() - 4 * 86400_000).toISOString().slice(0, 10));
    expect((await ingestAnalyticsSnapshots()).errors).toEqual([]);
    expect(await sql.all('SELECT user_id FROM analytics_snapshots')).toEqual([{ user_id: 'api-id' }]);
  });

  it('returning an account to the directory clears its activity record too', async () => {
    const { POST } = await import('@/app/api/admin/department-sync/route');
    await addUser('ana', 'Ana@t.local');
    await addUser('ben', 'ben@t.local');
    await sql.exec(`UPDATE users SET department_source = 'manual'; UPDATE admin_users SET department_source = 'manual';`);
    expect((await POST(post('/api/admin/department-sync', { action: 'return', kind: 'admin', id: 'a-ana' }))).status).toBe(200);
    expect(await sql.all('SELECT id, department_source FROM users ORDER BY id')).toEqual([{ id: 'ana', department_source: null }, { id: 'ben', department_source: 'manual' }]);
  });
});
