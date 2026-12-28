// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Audit Log's search finds people by name and email, and a source that cannot be read is an
// error, never an empty log.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';
import { createTestDatabase } from './helpers/db';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...await orig<typeof import('@/lib/auth/admin-auth')>(),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@test.local' }),
}));
vi.mock('@/lib/audit/log', () => ({ logAccess: vi.fn() }));

let sql: TestSql;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  await sql.run(`INSERT INTO users (id, email, display_name) VALUES ('id-1', 'maya@corp.test', 'Maya Kapoor'), ('id-2', 'ben@corp.test', 'Ben')`);
  const prompt = (id: string, user: string, surface: string, at: number) => sql.run(
    `INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, content_preview, occurred_at)
     VALUES (?, ?, ?, 'cowork_user_message', ?, 'otel', 'Do the work', 'Do the work', ?)`, [id, `s-${id}`, user, surface, at]);
  await prompt('cw-maya', 'id-1', 'cowork', 100);
  await prompt('ch-maya', 'id-1', 'chat', 200);
  await prompt('cw-ben', 'id-2', 'cowork', 300);
  await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, surface, source, occurred_at) VALUES ('sk-maya', 's', 'id-1', 'board-pack', 'cowork', 'otel', 400)`);
  await sql.run(`INSERT INTO compliance_events (id, user_id, event_type, surface, flagged, occurred_at, ingested_at) VALUES ('ce-maya', 'id-1', 'message', 'chat', 0, 500, 500)`);
}, 240_000);
afterAll(async () => cleanup());

const search = async (q: string) => {
  const { GET } = await import('@/app/api/events/route');
  return GET(new NextRequest(`http://localhost/api/events?search=${encodeURIComponent(q)}`));
};

describe('the Audit Log search', () => {
  it('finds a person by name or email in every kind of row', async () => {
    const ids = async (q: string) => ((await (await search(q)).json()) as Array<{ id: string }>).map(r => r.id).sort();
    expect(await ids('kapoor')).toEqual(['ce-maya', 'ch-maya', 'cw-maya', 'sk-maya']);
    expect(await ids('ben@corp')).toEqual(['cw-ben']);
  });

  it('pages through rows recorded in the same second without repeating or skipping one', async () => {
    // Ids whose order depends on the collation, in every source, all in one second.
    const ids = ['B1', 'a1', 'a-2', 'A_3', 'b4', '_c5', 'C6'];
    for (const i of ids) {
      for (const surface of ['cowork', 'chat']) {
        await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at) VALUES (?, 's', 'id-2', 'cowork_user_message', ?, 'otel', 'tie', 900)`, [`${i}-${surface}`, surface]);
      }
      await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, surface, source, occurred_at) VALUES (?, 's', 'id-2', 'x', 'cowork', 'otel', 900)`, [`${i}-sk`]);
      await sql.run(`INSERT INTO cowork_mcp_invocations (id, session_id, user_id, mcp_server, mcp_tool, surface, source, occurred_at) VALUES (?, 's', 'id-2', 'x', 'y', 'cowork', 'otel', 900)`, [`${i}-mc`]);
      await sql.run(`INSERT INTO compliance_events (id, user_id, event_type, surface, flagged, occurred_at, ingested_at) VALUES (?, 'id-2', 'message', 'chat', 0, 900, 900)`, [`${i}-ce`]);
    }
    const { GET } = await import('@/app/api/events/route');
    for (const [filter, total] of [['', 35], ['&source=chat', 7], ['&app=cowork', 7], ['&surface=cowork', 21]] as const) {
      const seen: string[] = [];
      for (let offset = 0; offset < total; offset += 3) {
        const page = await (await GET(new NextRequest(`http://localhost/api/events?userId=id-2&dateFrom=900${filter}&limit=3&offset=${offset}`))).json() as Array<{ id: string }>;
        seen.push(...page.map(r => r.id));
      }
      expect(seen, filter).toHaveLength(total);
      expect(new Set(seen).size, filter).toBe(total);
      expect(seen, filter).toEqual([...seen].sort().reverse());
    }
  });

  it('fails when a source cannot be read, rather than saying there are no events', async () => {
    await sql.run('ALTER TABLE cowork_skill_invocations RENAME TO cowork_skill_invocations_gone');
    try {
      const res = await search('kapoor');
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: "Couldn't load the Audit Log." });
    } finally {
      await sql.run('ALTER TABLE cowork_skill_invocations_gone RENAME TO cowork_skill_invocations');
    }
  });
});
