// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Changing and deleting alerts: who did it is kept on the alert, and every change, one alert or
// many, goes to the access log with how many it covered.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const { admin, logAccess } = vi.hoisted(() => ({
  admin: { authenticated: true, role: 'admin', userId: 'adm-1', email: 'admin@test.local' },
  logAccess: vi.fn(async (_: Record<string, unknown>) => {}),
}));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => admin,
  requireAdmin: async () => (admin.role === 'admin' ? admin : null),
}));
vi.mock('@/lib/audit/log', () => ({ logAccess }));

let sql: TestSql;
let cleanup: () => Promise<void>;
let route: typeof import('@/app/api/alerts/route');

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
  route = await import('@/app/api/alerts/route');
});
afterAll(async () => cleanup());

const ALERTS: Array<[string, string, string]> = [
  ['a1', 'policy', 'open'], ['a2', 'policy', 'open'], ['a3', 'code_cost_spike', 'open'],
  ['a4', 'policy', 'resolved'], ['a5', 'code_cost_spike', 'dismissed'], ['a6', 'policy', 'acknowledged'],
];
beforeEach(async () => {
  logAccess.mockClear();
  admin.role = 'admin';
  await sql.exec('DELETE FROM alerts');
  for (const [id, type, status] of ALERTS) {
    await sql.run(`INSERT INTO alerts (id, alert_type, severity, title, explanation, status) VALUES (?, ?, 'medium', 't', 'e', ?)`, [id, type, status]);
  }
});

const send = (method: 'PATCH' | 'DELETE', body?: unknown) =>
  route[method](new NextRequest('http://localhost/api/alerts', { method, ...(body ? { body: JSON.stringify(body) } : {}) }));
const alert = (id: string) => sql.get(`SELECT status, resolved_by FROM alerts WHERE id = ?`, [id]);
const ids = async () => (await sql.all(`SELECT id FROM alerts ORDER BY id`)).map((r) => (r as { id: string }).id);

describe('changing alerts', () => {
  it('records who resolved one, never who the browser says did', async () => {
    expect((await send('PATCH', { id: 'a1', status: 'resolved', resolved_by: 'someone-else' })).status).toBe(200);
    expect(await alert('a1')).toMatchObject({ status: 'resolved', resolved_by: 'adm-1' });
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm-1', resource: 'alerts', action: 'WRITE', detail: 'id=a1 status=resolved' }));
  });

  it('records who changed many, how many and which category', async () => {
    const res = await send('PATCH', { bulk_from: 'open', status: 'dismissed', category: 'security-compliance' });
    expect(await res.json()).toMatchObject({ updated: 2 });
    expect(await alert('a2')).toMatchObject({ status: 'dismissed', resolved_by: 'adm-1' });
    expect(await alert('a3')).toMatchObject({ status: 'open' });
    expect(logAccess).toHaveBeenCalledTimes(1);
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm-1', action: 'WRITE', detail: 'bulk from=open to=dismissed category=security-compliance count=2' }));
  });

  it('refuses a category it does not know rather than changing every alert', async () => {
    expect((await send('PATCH', { bulk_from: 'open', status: 'dismissed', category: 'nonsense' })).status).toBe(400);
    expect(await alert('a1')).toMatchObject({ status: 'open' });
  });
});

describe('deleting resolved and dismissed alerts', () => {
  it('deletes both, in every category, and logs who and how many', async () => {
    expect(await (await send('DELETE')).json()).toMatchObject({ deleted: 2 });
    expect(await ids()).toEqual(['a1', 'a2', 'a3', 'a6']);
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm-1', resource: 'alerts', action: 'DELETE', outcome: 'success', detail: 'all resolved and dismissed, every category: count=2' }));
  });

  it('is refused to anyone but an admin', async () => {
    admin.role = 'manager';
    expect((await send('DELETE')).status).toBe(403);
    expect(await ids()).toHaveLength(6);
  });
});
