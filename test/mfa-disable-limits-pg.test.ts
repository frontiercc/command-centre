// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Turning off two-factor sign-in asks for the password again. A wrong one there is limited and
// counts towards the account lock, exactly as on the sign-in page.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const UID = 'mfa_limits';
vi.mock('@/lib/auth/admin-auth', async importActual => ({
  ...(await importActual<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'mfa_limits', email: 'mfa@test.local', role: 'admin' })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
let POST: typeof import('@/app/api/admin/mfa/disable/route').POST;
let MAX: number;
const GOOD = 'correct horse battery';

const tryWith = (password: string) => POST(new NextRequest('http://localhost/api/admin/mfa/disable', { method: 'POST', body: JSON.stringify({ password }) }));
const state = () => sql.get<{ totp_enabled: number; failed_login_count: number; locked_until: number | null }>('SELECT totp_enabled, failed_login_count, locked_until FROM admin_users WHERE id = ?', [UID]);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ POST } = await import('@/app/api/admin/mfa/disable/route'));
  MAX = (await import('@/lib/auth/lockout')).MAX_FAILED_ATTEMPTS;
});
afterAll(async () => { vi.useRealTimers(); await cleanup(); });
beforeEach(async () => {
  const { hashPassword } = await import('@/lib/auth/admin-auth');
  // A fresh minute for the per-minute limit, which is kept in memory.
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 120_000 });
  await sql.run('DELETE FROM admin_users WHERE id = ?', [UID]);
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, display_name, role, totp_enabled) VALUES (?, 'mfa@test.local', ?, 'M', 'admin', 1)`, [UID, hashPassword(GOOD)]);
});

describe('turning off two-factor sign-in', () => {
  it('works with the right password', async () => {
    expect((await tryWith(GOOD)).status).toBe(200);
    expect((await state())!.totp_enabled).toBe(0);
  });
  it('clears earlier wrong tries once the right password is given, as sign-in does', async () => {
    await sql.run('UPDATE admin_users SET failed_login_count = ? WHERE id = ?', [MAX - 1, UID]);
    expect((await tryWith(GOOD)).status).toBe(200);
    expect((await state())!.failed_login_count).toBe(0);
  });
  it('counts wrong passwords towards the account lock, and allows five tries a minute', async () => {
    for (let i = 0; i < 5; i++) expect((await tryWith('wrong')).status).toBe(401);
    expect((await state())!.failed_login_count).toBe(5);
    expect((await tryWith(GOOD)).status).toBe(429);
    expect((await state())!.totp_enabled).toBe(1);
  });
  it('locks the account at the limit, then refuses even the right password', async () => {
    await sql.run('UPDATE admin_users SET failed_login_count = ? WHERE id = ?', [MAX - 1, UID]);
    expect((await tryWith('wrong')).status).toBe(429);
    expect((await state())!.locked_until).not.toBeNull();
    expect((await tryWith(GOOD)).status).toBe(429);
    expect((await state())!.totp_enabled).toBe(1);
    const seen = await sql.all<{ event_type: string }>(`SELECT event_type FROM auth_events ORDER BY 1`);
    expect(seen.map(e => e.event_type)).toContain('admin_account_locked');
  });
});
