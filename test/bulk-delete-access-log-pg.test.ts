// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// "Run cleanup now" and "Clear Audit Log & Alerts" each leave a line in the access log. Postgres.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';

const { admin, logAccess } = vi.hoisted(() => ({
  admin: { authenticated: true, role: 'admin', userId: 'adm-1', email: 'admin@test.local' },
  logAccess: vi.fn(async (_: Record<string, unknown>) => {}),
}));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => admin,
  requireAdmin: async () => admin,
}));
vi.mock('@/lib/audit/log', () => ({ logAccess }));

let cleanup: () => Promise<void>;
beforeAll(async () => {
  const db = await createTestDatabase();
  cleanup = db.cleanup;
  await db.sql.exec(`INSERT INTO alerts (id, alert_type, severity, title, explanation, status, generated_at) VALUES ('old', 'policy', 'low', 't', 'e', 'resolved', 1000), ('open', 'policy', 'low', 't', 'e', 'open', 1000)`);
}, 120_000);
afterAll(async () => cleanup?.());

describe('deleting many records at once', () => {
  it('a clean-up run by hand says who ran it and what it removed', async () => {
    const { POST } = await import('@/app/api/retention/run/route');
    expect((await POST(new NextRequest('http://localhost/api/retention/run', { method: 'POST' }))).status).toBe(200);
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm-1', resource: 'retention', action: 'DELETE', outcome: 'success', detail: expect.stringMatching(/mode=strip .*alerts=1/) }));
  });
  it('so does clearing the Audit Log and alerts', async () => {
    logAccess.mockClear();
    const { POST } = await import('@/app/api/admin/clear-data/route');
    expect((await POST(new NextRequest('http://localhost/api/admin/clear-data', { method: 'POST', body: JSON.stringify({ confirm: 'DELETE' }) }))).status).toBe(200);
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'adm-1', action: 'DELETE', outcome: 'success', detail: 'cleared: count=1' }));
  });
});
