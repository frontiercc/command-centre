// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Spend Review's canSeePrompts says exactly what the session click-through
// would answer, for every kind of viewer (real accounts and sessions).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/audit/log', async (importActual) => ({ ...(await importActual<typeof import('@/lib/audit/log')>()), logAccess: vi.fn(async () => {}) }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const now = Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
  const { saveConfig } = await import('@/lib/config');
  await saveConfig({ chargebackEnabled: 'true' });
  for (const [id, dept] of [['p-sales', 'Sales'], ['p-hr', 'HR'], ['p-none', null]]) {
    await sql.run('INSERT INTO users (id, email, display_name, department) VALUES (?, ?, ?, ?)', [id, `${id}@test.local`, id, dept]);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at)
      VALUES (?, ?, ?, 'cowork_user_message', 'cowork', 'otel', 'walrus', 'walrus', ?)`, [`m-${id}`, `s-${id}`, id, now - 60]);
  }
}, 120_000);
afterAll(async () => cleanup?.());

let n = 0;
/** Signs in someone with a role made for the test, or a built-in one when nothing is added or switched off. */
async function signIn(base: string, department: string | null, opts: { extra?: string[]; off?: string[]; linked?: string } = {}): Promise<string> {
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const { createRole, setAccountRole } = await import('@/lib/auth/roles');
  const user = await createAdminUser({ email: `viewer-${++n}@test.local`, passwordHash: 'x', role: base as never, department });
  if (opts.extra || opts.off) await setAccountRole(user.id, (await createRole({ name: `Role ${n}`, base, extra: opts.extra, off: opts.off })).key);
  if (opts.linked) await sql.run('UPDATE admin_users SET linked_cowork_user_id = ? WHERE id = ?', [opts.linked, user.id]);
  return (await createSession({ userId: user.id, expiresAt: now + 3600 })).token;
}
const req = (url: string, token: string) => new NextRequest(`http://localhost${url}`, { headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });

async function both(token: string, userId: string) {
  const review = await (await import('@/app/api/finance/spend-review/[userId]/route')).GET(req(`/api/finance/spend-review/${userId}`, token), { params: Promise.resolve({ userId }) });
  const session = await (await import('@/app/api/finance/spend-review/[userId]/sessions/[sessionId]/route')).GET(
    req(`/api/finance/spend-review/${userId}/sessions/s-${userId}`, token), { params: Promise.resolve({ userId, sessionId: `s-${userId}` }) });
  const served = session.status === 200 && JSON.stringify(await session.json()).includes('walrus');
  return { status: review.status, says: review.status === 200 ? (await review.json()).canSeePrompts : null, served };
}

describe('canSeePrompts on Spend Review', () => {
  it.each<[string, string, string | null, { extra?: string[]; off?: string[] }, string, boolean]>([
    ['a Viewer given the page and prompt text, own department', 'viewer', 'Sales', { extra: ['finops.spendreview', 'prompts'] }, 'p-sales', true],
    ['the same, another department', 'viewer', 'Sales', { extra: ['finops.spendreview', 'prompts'] }, 'p-hr', false],
    ['the same, with no department', 'viewer', null, { extra: ['finops.spendreview', 'prompts'] }, 'p-sales', false],
    ['the same, about someone with no department', 'viewer', 'Sales', { extra: ['finops.spendreview', 'prompts'] }, 'p-none', false],
    ['a Viewer given the page without prompt text', 'viewer', 'Sales', { extra: ['finops.spendreview'] }, 'p-sales', false],
    ['a Pulse role given both', 'pulse', 'Sales', { extra: ['finops.spendreview', 'prompts'] }, 'p-sales', true],
    ['a manager, own department', 'manager', 'Sales', {}, 'p-sales', true],
    ['a manager, another department', 'manager', 'Sales', {}, 'p-hr', false],
    ['a manager with prompt text off', 'manager', 'Sales', { off: ['prompts'] }, 'p-sales', false],
    ['an admin', 'admin', null, {}, 'p-none', true],
  ])('%s', async (_name, base, department, role, userId, expected) => {
    const opts = Object.keys(role).length > 0 ? role : {};
    expect(await both(await signIn(base, department, opts), userId)).toEqual({ status: 200, says: expected, served: expected });
  });

  it('someone who only has their own review does not gain the prompts, whatever else they see', async () => {
    const plain = await signIn('pulse', 'Sales', { linked: 'p-sales' });
    expect(await both(plain, 'p-sales')).toEqual({ status: 200, says: false, served: false });
    const withText = await signIn('viewer', 'Sales', { extra: ['prompts'], linked: 'p-sales' });
    expect(await both(withText, 'p-sales')).toEqual({ status: 200, says: false, served: false });
    expect((await both(plain, 'p-hr')).status).toBe(403);
  });
});
