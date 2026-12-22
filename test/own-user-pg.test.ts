// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Which activity record is the signed-in person's own: the linked one, else the same email.
// And the capabilities list, which shows and lets people act on their own only.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const session = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/admin-auth', async importOriginal => ({ ...(await importOriginal<object>()), getAdminSession: async () => session.value }));

let sql: TestSql;
let cleanup: () => Promise<void>;
let ownUserId: typeof import('@/lib/auth/own-user').ownUserId;
let route: typeof import('@/app/api/pulse/capabilities/route');

const as = (userId: string, email: string, role = 'pulse') => { session.value = { authenticated: true, userId, email, role, department: 'Sales' }; };
const list = async (query = '') => (await (await route.GET(new NextRequest(`http://localhost/api/pulse/capabilities${query}`))).json() as { candidates: Array<{ title: string }> }).candidates.map(c => c.title).sort();
const dismiss = async (id: number) => (await route.PATCH(new NextRequest('http://localhost/api/pulse/capabilities', { method: 'PATCH', body: JSON.stringify({ id, action: 'dismiss' }) }))).status;
const idOf = async (title: string) => (await sql.get<{ id: number }>('SELECT id FROM pulse_events WHERE title = ?', [title]))!.id;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ ownUserId } = await import('@/lib/auth/own-user'));
  route = await import('@/app/api/pulse/capabilities/route');
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('ana-id', 'ana@t.local', 'Sales'), ('ben-id', 'ben@t.local', 'Sales'), ('old-id', 'cat@t.local', 'Sales'), ('cat-id', 'cat-work@t.local', 'Sales')`);
  // Ana is not linked. Cat is linked to a record other than the one with their email. Dee has no record.
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, linked_cowork_user_id) VALUES ('a-ana', 'ana@t.local', 'x', 'pulse', NULL), ('a-cat', 'cat@t.local', 'x', 'pulse', 'cat-id'), ('a-dee', 'dee@t.local', 'x', 'pulse', NULL)`);
});
afterAll(async () => { await cleanup(); });
beforeEach(async () => {
  await sql.run('DELETE FROM pulse_events');
  for (const [user, title] of [['ana-id', 'Ana'], ['ben-id', 'Ben'], ['cat-id', 'Cat'], ['old-id', 'Old']]) {
    await sql.run(`INSERT INTO pulse_events (user_id, event_type, status, title, tier, detected_at) VALUES (?, 'capability_creation', 'candidate', ?, 3, 1)`, [user, title]);
  }
});

describe('ownUserId', () => {
  it('is the linked record, else the one with the same email, else nothing', async () => {
    expect(await ownUserId({ userId: 'a-cat', email: 'cat@t.local' })).toBe('cat-id');
    expect(await ownUserId({ userId: 'a-ana', email: 'ana@t.local' })).toBe('ana-id');
    expect(await ownUserId({ userId: 'a-dee', email: 'dee@t.local' })).toBeNull();
    expect(await ownUserId({})).toBeNull();
  });
});

describe('/api/pulse/capabilities', () => {
  it('shows a person whose account is not linked their own, and nobody else\u2019s', async () => {
    as('a-ana', 'ana@t.local');
    expect(await list()).toEqual(['Ana']);
    expect(await list('?scope=user')).toEqual(['Ana']);
  });
  it('shows a linked person the linked record\u2019s', async () => {
    as('a-cat', 'cat@t.local');
    expect(await list()).toEqual(['Cat']);
  });
  it('shows someone with no record nothing, and an admin everything', async () => {
    as('a-dee', 'dee@t.local');
    expect(await list()).toEqual([]);
    as('a-dee', 'dee@t.local', 'admin');
    expect(await list()).toEqual(['Ana', 'Ben', 'Cat', 'Old']);
    expect(await list('?scope=user')).toEqual([]);
  });
  it('lets a person act on their own only', async () => {
    as('a-ana', 'ana@t.local');
    expect(await dismiss(await idOf('Ben'))).toBe(403);
    expect(await dismiss(await idOf('Ana'))).toBe(200);
    as('a-dee', 'dee@t.local');
    expect(await dismiss(await idOf('Ben'))).toBe(403);
    expect(await list()).toEqual([]);
  });
});
