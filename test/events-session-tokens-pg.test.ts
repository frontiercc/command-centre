// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Opening a prompt in the Audit Log adds its session's input and output tokens together. PostgreSQL
// returns 64-bit columns as text, and two texts added are joined: 16547 and 1806 read as 165471806.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@x.test' }),
}));
vi.mock('@/lib/audit/log', () => ({ logAccess: vi.fn() }));

let sql: TestSql, cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ sql, cleanup } = await (await import('./helpers/db')).createTestDatabase());
  await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@x.test')`);
  for (const [i, surface] of ['code', 'cowork'].entries()) {
    await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at, created_at) VALUES (?, ?, 'u1', 'otel', 1, 1)`, [`s-${surface}`, `s-${surface}`]);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at) VALUES (?, ?, 'u1', ?, ?, 'otel', 'hi', 'hi', ?)`, [`m-${surface}`, `s-${surface}`, `${surface}_user_message`, surface, 100 + i]);
  }
  await sql.run(`INSERT INTO code_session_stats (session_id, user_id, input_tokens, output_tokens, first_at, last_at, computed_at) VALUES ('s-code', 'u1', 16547, 1806, 1, 2, 3)`);
  await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, total_input_tokens, total_output_tokens, first_event_at, last_event_at, computed_at) VALUES ('s-cowork', 'u1', 3000000000, 250, 1, 2, 3)`);
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });

describe('the Audit Log\u2019s session token count', () => {
  it.each([['m-code', 18353], ['m-cowork', 3000000250]])('%s adds up to %i', async (id, total) => {
    const { GET } = await import('@/app/api/events/route');
    const rows = await (await GET(new NextRequest('http://localhost/api/events'))).json() as Array<{ id: string; session_enrichment: string }>;
    const e = JSON.parse(rows.find(r => r.id === id)!.session_enrichment);
    expect(e.input_tokens + e.output_tokens).toBe(total);
  });
});
