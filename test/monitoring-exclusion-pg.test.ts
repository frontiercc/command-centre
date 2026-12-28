// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// "Exclude people from monitoring" covers Anthropic's Analytics API too, matching the email as the
// other paths do: spaces and capitals ignored. The Compliance activity feed is the audit trail of
// sign-ins and admin actions, so it is kept for everyone. Postgres.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/ingestion/scheduler', () => ({ withBackoff: (fn: () => unknown) => fn() }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const realFetch = global.fetch;

beforeAll(async () => {
  const db = await createTestDatabase();
  sql = db.sql;
  cleanup = db.cleanup;
  const { setConfigValue } = await import('@/lib/config');
  await setConfigValue('otelExcludedEmails', JSON.stringify([' Boss@Test.Local ']));
}, 120_000);
afterAll(async () => cleanup?.());
afterEach(() => { global.fetch = realFetch; });

const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
const emails = async () => (await sql.all<{ email: string }>(`SELECT email FROM users ORDER BY email`)).map(r => r.email.toLowerCase());

describe('people excluded from monitoring', () => {
  it("get no person record and no daily activity from Anthropic's Analytics API", async () => {
    const { setConfigValue } = await import('@/lib/config');
    await setConfigValue('anthropicAnalyticsApiKey', 'test-key');
    global.fetch = vi.fn(async (url: string | URL) => answer(String(url).includes('/users') ? {
      data: ['boss@test.local', 'worker@test.local'].map(email_address => ({ user: { id: `a-${email_address}`, email_address }, chat_metrics: { message_count: 3 } })),
      next_page: null,
    } : { data: [] })) as unknown as typeof fetch;
    const { ingestAnalyticsSnapshots } = await import('@/lib/anthropic/analytics');
    const result = await ingestAnalyticsSnapshots();
    expect(result.snapshotsUpserted).toBeGreaterThan(0);
    expect(await emails()).toEqual(['worker@test.local']);
    expect(await sql.all(`SELECT DISTINCT user_id FROM analytics_snapshots`)).toEqual([{ user_id: 'a-worker@test.local' }]);
  });

  it('stay in the Compliance activity feed, the audit trail kept for everyone', async () => {
    const { getConfigValue, setConfigValue } = await import('@/lib/config');
    await setConfigValue('complianceAccessKey', 'test-key');
    const at = new Date().toISOString();
    const by = (id: string, email_address: string) => ({ id, type: 'claude_user_signed_in', created_at: at, actor: { type: 'user_actor', email_address, user_id: `c-${id}` } });
    global.fetch = vi.fn(async () => answer({ data: [by('e1', 'BOSS@test.local'), by('e2', 'worker@test.local')], has_more: false, last_id: 'e2' })) as unknown as typeof fetch;
    const { runActivitySync } = await import('@/lib/compliance/activity-sync');
    expect(await runActivitySync()).toEqual({ activities: 2, errors: [] });
    expect(await sql.all(`SELECT id FROM compliance_events ORDER BY id`)).toEqual([{ id: 'e1' }, { id: 'e2' }]);
    expect(await getConfigValue('complianceActivityCursorAsc')).toBe('e2');
  });
});
