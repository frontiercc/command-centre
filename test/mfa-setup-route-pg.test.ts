// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Two-factor sign-in is switched on only once the person proves their app gives the right code.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const UID = 'mfa_setup';
vi.mock('@/lib/auth/admin-auth', async importActual => ({
  ...(await importActual<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'mfa_setup', email: 'setup@test.local', role: 'admin' })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
let POST: typeof import('@/app/api/admin/mfa/setup/route').POST;
let totp: typeof import('@/lib/auth/totp');

const send = (body: object) => POST(new NextRequest('http://localhost/api/admin/mfa/setup', { method: 'POST', body: JSON.stringify(body) }));
const state = async () => (await sql.get<{ totp_enabled: number; totp_secret: string | null }>('SELECT totp_enabled, totp_secret FROM admin_users WHERE id = ?', [UID]))!;
const recoveryCodes = async () => (await sql.get<{ c: number }>('SELECT COUNT(*) AS c FROM totp_recovery_codes WHERE user_id = ?', [UID]))!.c;
/** A six-digit code the secret does not give now or in the steps either side. */
const wrongCode = (secret: string) => {
  for (let n = 0; ; n++) {
    const code = String(n).padStart(6, '0');
    if (!totp.verifyTotpCode(code, secret)) return code;
  }
};

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ POST } = await import('@/app/api/admin/mfa/setup/route'));
  totp = await import('@/lib/auth/totp');
});
afterAll(async () => { await cleanup(); });
beforeEach(async () => {
  await sql.run('DELETE FROM totp_recovery_codes WHERE user_id = ?', [UID]);
  await sql.run('DELETE FROM admin_users WHERE id = ?', [UID]);
  await sql.run(`INSERT INTO admin_users (id, email, password_hash, display_name, role) VALUES (?, 'setup@test.local', 'x', 'S', 'admin')`, [UID]);
});

describe('POST /api/admin/mfa/setup', () => {
  it('saves nothing for a wrong or missing code', async () => {
    const secret = totp.generateTotpSecret();
    for (const body of [{ secret, code: wrongCode(secret) }, { secret }, { code: totp.currentTotpCode(secret) }]) {
      expect((await send(body)).status).toBe(400);
      expect(await state()).toEqual({ totp_enabled: 0, totp_secret: null });
      expect(await recoveryCodes()).toBe(0);
    }
  });
  it('switches on with the right code and gives ten recovery codes', async () => {
    const secret = totp.generateTotpSecret();
    const res = await send({ secret, code: totp.currentTotpCode(secret) });
    expect(res.status).toBe(200);
    const codes = (await res.json()).recoveryCodes as string[];
    expect(codes).toHaveLength(10);
    expect((await state()).totp_enabled).toBe(1);
    // What was saved is what the person was given: their secret, and codes that match.
    const { readTotpSeed } = await import('@/lib/db/admin-queries');
    expect(readTotpSeed(UID, (await state()).totp_secret)).toBe(secret);
    const saved = await sql.all<{ code_hash: string }>('SELECT code_hash FROM totp_recovery_codes WHERE user_id = ?', [UID]);
    expect(saved.map(r => r.code_hash).sort()).toEqual(codes.map(totp.hashRecoveryCode).sort());
  });
  it('does not replace a working setup', async () => {
    const first = totp.generateTotpSecret();
    await send({ secret: first, code: totp.currentTotpCode(first) });
    const before = await state();
    const second = totp.generateTotpSecret();
    expect((await send({ secret: second, code: totp.currentTotpCode(second) })).status).toBe(400);
    expect(await state()).toEqual(before);
  });
});
