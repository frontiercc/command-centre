// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Wiping the Audit Log and alerts needs the word DELETE typed exactly, and leaves a record.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/auth/admin-auth', async importActual => ({
  ...(await importActual<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'a1', email: 'a@test.local', role: 'admin' })),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
let POST: typeof import('@/app/api/admin/clear-data/route').POST;

const send = (body: string) => POST(new NextRequest('http://localhost/api/admin/clear-data', { method: 'POST', body }));
const alerts = async () => (await sql.get<{ c: number }>('SELECT COUNT(*) AS c FROM alerts'))!.c;
const records = async () => (await sql.get<{ c: number }>(`SELECT COUNT(*) AS c FROM auth_events WHERE event_type = 'audit_alerts_cleared'`))!.c;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ POST } = await import('@/app/api/admin/clear-data/route'));
  await sql.run(`INSERT INTO alerts (id, alert_type, severity, title, explanation) VALUES ('a1', 'anomaly', 'high', 't', 'e')`);
  await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@test.local')`);
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, occurred_at) VALUES ('m1', 's1', 'u1', 'cowork_user_message', 1)`);
});
afterAll(async () => { await cleanup(); });

describe('POST /api/admin/clear-data', () => {
  it.each(['{}', '{"confirm":""}', '{"confirm":"delete"}', '{"confirm":"DELETE "}', '{"confirm":true}', 'not json'])('wipes nothing for %s', async body => {
    expect((await send(body)).status).toBe(400);
    expect(await alerts()).toBe(1);
    expect(await records()).toBe(0);
  });
  it('wipes once DELETE is typed, and records who did it', async () => {
    const res = await send('{"confirm":"DELETE"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, total: 2, counts: { alerts: 1, cowork_messages: 1 } });
    expect(await alerts()).toBe(0);
    expect((await sql.get<{ c: number }>('SELECT COUNT(*) AS c FROM cowork_messages'))!.c).toBe(0);
    const event = await sql.get<{ details: string }>(`SELECT details FROM auth_events WHERE event_type = 'audit_alerts_cleared'`);
    expect(event!.details).toContain('a@test.local');
  });
});
