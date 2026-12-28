// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People an admin loaded ahead of time (Admin > Ingestion > Pre-populate users) are not "seen
// through Claude telemetry" until their telemetry arrives, whichever product it comes from, and
// they are new on the day it does.
import { readFileSync } from 'fs';
import path from 'path';
import { it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, role: 'admin', userId: 'admin-1', email: 'admin@example.org' })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup());

const status = async () => (await (await import('@/app/api/admin/otel-status/route')).GET(new NextRequest('http://x/api/admin/otel-status'))).json();
const row = (email: string) => sql.get<{ source: string; first_seen_at: number; department: string | null }>(`SELECT source, first_seen_at, department FROM users WHERE email = ?`, [email]);
const span = (email: string, id: string) => ({
  resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'office-agent' } }] },
    scopeSpans: [{ spans: [{
      name: 'agent.query', spanId: id, traceId: `t-${id}`, startTimeUnixNano: `${NOW}000000000`, endTimeUnixNano: `${NOW + 1}000000000`,
      attributes: [{ key: 'user.email', value: { stringValue: email } }, { key: 'session.id', value: { stringValue: `s-${id}` } },
        { key: 'agent.surface', value: { stringValue: 'sheet' } }, { key: 'agent.vendor', value: { stringValue: 'm' } }],
    }] }],
  }],
});

it('counts a loaded person only once their telemetry arrives, and as new that day', async () => {
  const { POST } = await import('@/app/api/admin/otel-prepopulate/route');
  const people = ['ana', 'ben', 'cy', 'dee'].map(n => ({ email: `${n}@example.org`, department: 'Finance' }));
  await POST(new NextRequest('http://x/api/admin/otel-prepopulate', { method: 'POST', body: JSON.stringify({ users: people }) }));
  await sql.run(`UPDATE users SET first_seen_at = ?`, [NOW - 20 * DAY]);

  expect(await status()).toMatchObject({ otelUserCount: 0, newUsersToday: 0, recentOtelUsers: [] });
  const { getDataSourceStatus } = await import('@/lib/config');
  expect((await getDataSourceStatus()).otelCowork).toBe(false);

  // Claude in Excel, for somebody loaded and for somebody first seen through OpenAI.
  await sql.run(`INSERT INTO users (id, email, source, first_seen_at, last_seen_at) VALUES ('oa', 'oa@example.org', 'openai', ?, ?)`, [NOW - 30 * DAY, NOW - DAY]);
  const { processOfficeSpans } = await import('@/lib/otel/office-receiver');
  for (const [i, email] of ['ana@example.org', 'oa@example.org'].entries()) expect((await processOfficeSpans(span(email, `x${i}`))).errors).toEqual([]);
  expect(await row('ana@example.org')).toMatchObject({ source: 'otel', department: 'Finance' });
  expect((await row('ana@example.org'))!.first_seen_at).toBeGreaterThanOrEqual(NOW);
  expect(await row('oa@example.org')).toMatchObject({ source: 'otel', first_seen_at: NOW - 30 * DAY });
  expect(await status()).toMatchObject({ otelUserCount: 2, newUsersToday: 1 });

  // Through the other routes they are that route's people, not telemetry's.
  const { resolveOtelUser } = await import('@/lib/otel/resolve-user');
  const { resolveUserByEmail } = await import('@/lib/compliance/chat-sync');
  const { getTypedClient } = await import('@/lib/db/client');
  const db = await getTypedClient();
  await resolveOtelUser(db, { email: 'ben@example.org', installationId: null, displayName: 'Ben', department: null, surface: 'cowork', nowS: NOW, eventCount: 1, userSource: 'openai' });
  await resolveUserByEmail(db, 'cy@example.org', 'fallback', NOW);
  expect(await row('ben@example.org')).toMatchObject({ source: 'openai', first_seen_at: NOW });
  expect(await row('cy@example.org')).toMatchObject({ source: 'compliance', first_seen_at: NOW });
  expect(await row('dee@example.org')).toMatchObject({ source: 'prepopulated', first_seen_at: NOW - 20 * DAY });
  expect((await status()).otelUserCount).toBe(2);
}, 60_000);

it("arrives through Anthropic's Analytics API as its person, first seen then", async () => {
  await sql.run(`INSERT INTO users (id, email, source, first_seen_at) VALUES ('ann', 'ann@example.org', 'prepopulated', ?)`, [NOW - 20 * DAY]);
  await (await import('@/lib/config')).setConfigValue('anthropicAnalyticsApiKey', 'test-key');
  const record = { user: { id: 'acct-ann', email_address: 'ann@example.org' }, chat_metrics: { message_count: 3 } };
  const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ data: [record], next_page: null }), { status: 200 }));
  try {
    const { ingestAnalyticsSnapshots } = await import('@/lib/anthropic/analytics');
    expect((await ingestAnalyticsSnapshots()).errors).toEqual([]);
  } finally { f.mockRestore(); }
  const ann = (await row('ann@example.org'))!;
  expect(ann.source).toBe('analytics');
  expect(ann.first_seen_at).toBeGreaterThanOrEqual(NOW);
}, 60_000);

it('the stale-user cleanup still switches off a loaded person who never arrives', async () => {
  await sql.run(`UPDATE users SET first_seen_at = ? WHERE email = 'dee@example.org'`, [NOW - 60 * DAY]);
  await (await import('@/lib/jobs/user-cleanup')).runUserCleanup();
  expect((await sql.get<{ r: string }>(`SELECT deactivation_reason AS r FROM users WHERE email = 'dee@example.org'`))!.r).toBe('stale_otel_auto');
});

it('the migration gives people loaded before it the same source, and leaves everyone seen alone', async () => {
  await sql.run(`INSERT INTO users (id, email, source, first_seen_at, last_seen_at) VALUES ('old', 'old@example.org', 'otel', ?, NULL), ('real', 'real@example.org', 'otel', ?, ?)`, [NOW - DAY, NOW - DAY, NOW]);
  await sql.exec(readFileSync(path.join(process.cwd(), 'lib/db/migrations-pg/0081_prepopulated_people.sql'), 'utf8'));
  expect((await row('old@example.org'))!.source).toBe('prepopulated');
  expect((await row('real@example.org'))!.source).toBe('otel');
});
