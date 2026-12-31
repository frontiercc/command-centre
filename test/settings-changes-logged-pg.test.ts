// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Changes to where prompts are archived, GitHub, intent categories and the tiers leave an entry in
// the access audit log, with setting names and never a value; a completed password reset leaves one in
// the authentication event log.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const logged = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/audit/log', () => ({ logAccess: async (e: Record<string, unknown>) => { logged.push(e); } }));
vi.mock('@/lib/auth/admin-auth', async (original) => {
  const real = await original<typeof import('@/lib/auth/admin-auth')>();
  const session = { authenticated: true, role: 'admin', userId: 'a1', email: 'admin@example.com' };
  return { ...real, getAdminSession: async () => session, requireAdmin: async () => session };
});

let sql: TestSql; let cleanup: () => Promise<void>;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup());
beforeEach(() => { logged.length = 0; });
const req = (method: string, body: unknown) => new NextRequest('http://localhost/api/x', { method, headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.9' }, body: JSON.stringify(body) });
const by = { actorId: 'a1', actorEmail: 'admin@example.com', actorIp: '10.0.0.9', outcome: 'success' };

describe('settings changes in the access audit log', () => {
  it('archive settings: the names changed, never the bucket or a key', async () => {
    const { POST } = await import('@/app/api/archive/config/route');
    expect((await POST(req('POST', { archiveEnabled: true, archiveBucket: 'elsewhere', archiveSecretAccessKey: 'very-secret-value', archiveAccessKeyId: 'AKIA••••••••' }))).status).toBe(200);
    expect(logged).toEqual([{ ...by, resource: 'config', action: 'WRITE', detail: 'keys=archiveEnabled,archiveBucket,archiveSecretAccessKey' }]);
    expect(JSON.stringify(logged)).not.toMatch(/elsewhere|very-secret/);
  });
  it('GitHub mappings, token and commit authors', async () => {
    const { PUT } = await import('@/app/api/pulse/code/github/route');
    await PUT(req('PUT', { mappings: [{ repo: 'a', github_repo: 'org/a' }], token: 'ghp_secret' }));
    await sql.run("INSERT INTO users (id, email) VALUES ('u1', 'ana@example.com')");
    const identity = await import('@/app/api/pulse/code/github/identity/route');
    await identity.POST(req('POST', { identity: 'ana-gh', userId: 'u1' }));
    await identity.DELETE(req('DELETE', { identity: 'ana-gh' }));
    expect(logged.map(l => [l.resource, l.action])).toEqual([['pulse/code/github', 'WRITE'], ['config', 'WRITE'], ['pulse/code/github/identity', 'WRITE'], ['pulse/code/github/identity', 'DELETE']]);
    expect(JSON.stringify(logged)).not.toContain('ghp_secret');
  });
  it('a blank token changes nothing and logs nothing', async () => {
    const { PUT } = await import('@/app/api/pulse/code/github/route');
    await PUT(req('PUT', { token: '' }));
    expect(logged).toEqual([]);
  });
  it('intent categories and tiers; a preview of the tiers saves and logs nothing', async () => {
    const { POST } = await import('@/app/api/intent-categories/route');
    expect((await POST(req('POST', { custom: [{ id: 'c1', name: 'Mine', phrases: ['x y'], defaultSeverity: 'low' }] }))).status).toBe(200);
    const tiers = await import('@/app/api/pulse/admin/tiers/route');
    const { DEFAULT_TIER_CONFIG } = await import('@/lib/pulse/tier-config');
    expect((await tiers.POST(req('POST', { config: DEFAULT_TIER_CONFIG, preview: true }))).status).toBe(200);
    expect(logged).toHaveLength(1);
    expect((await tiers.POST(req('POST', { config: DEFAULT_TIER_CONFIG }))).status).toBe(200);
    expect(logged.map(l => l.detail)).toEqual(['0 built-in changed from default, 1 custom', 'keys=pulseClassifierConfig']);
  });
  it('Developer Pulse tiers and prices, and the weekly digest', async () => {
    const { DEFAULT_CODE_CLASSIFIER_CONFIG } = await import('@/lib/pulse/code/tier-config');
    await (await import('@/app/api/pulse/code/classifier/route')).POST(req('POST', { action: 'save-rubric', config: DEFAULT_CODE_CLASSIFIER_CONFIG }));
    await (await import('@/app/api/pulse/code/rates/route')).PUT(req('PUT', { rates: { mine: { in: 1, out: 2, cacheWrite: 1, cacheRead: 1 } } }));
    const url = 'https://hooks.slack.com/services/private';
    await (await import('@/app/api/admin/digest/route')).PUT(req('PUT', { digestEnabled: 'true', digestSlackWebhookUrl: url }));
    expect(logged.map(l => l.detail)).toEqual(['keys=codeClassifierConfig', 'keys=codeModelRates', 'keys=digestEnabled,digestSlackWebhookUrl']);
    expect(JSON.stringify(logged)).not.toContain(url);
  });
});

it('a completed password reset is in the authentication event log, without the password', async () => {
  await sql.run("INSERT INTO admin_users (id, email, password_hash, role) VALUES ('r1', 'reset@example.com', 'x', 'admin')");
  const { createPasswordResetToken } = await import('@/lib/db/admin-queries');
  const made = await createPasswordResetToken('r1');
  const token = typeof made === 'string' ? made : (made as { token: string }).token;
  const { POST } = await import('@/app/api/admin/reset-password/route');
  expect((await POST(req('POST', { token, password: 'a-long-new-password' }))).status).toBe(200);
  const row = await sql.get<{ ip: string; d: string }>("SELECT ip_address AS ip, details AS d FROM auth_events WHERE event_type = 'password_reset_completed'");
  expect(row!.ip).toBe('10.0.0.9');
  expect(JSON.parse(row!.d)).toEqual({ targetUserId: 'r1', targetEmail: 'reset@example.com' });
  expect((await POST(req('POST', { token, password: 'a-long-new-password' }))).status).toBe(400);
  expect((await sql.get<{ n: number }>("SELECT COUNT(*) AS n FROM auth_events WHERE event_type = 'password_reset_completed'"))!.n).toBe(1);
});
