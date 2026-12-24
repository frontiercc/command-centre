// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Someone who uses both Claude and ChatGPT is an active user of each, so active users can outnumber the
// people on record. Given both figures the briefing wrote "141 active users out of 100 people", although
// told not to: it is given the active count only, and not the smaller count of people in Anthropic's daily figures either.
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';

const sent: string[] = [];
vi.mock('@/lib/anthropic/grounded-json', async (orig) => ({
  ...(await orig<typeof import('@/lib/anthropic/grounded-json')>()),
  createGroundedJson: async (o: Record<string, unknown>) => { sent.push(Object.values(o).filter(v => typeof v === 'string').join('\n')); throw new Error('stop here'); },
}));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@x.test' }),
}));

let sql: TestSql, cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ sql, cleanup } = await (await import('./helpers/db')).createTestDatabase());
  await (await import('@/lib/config')).setConfigValue('anthropicAiApiKey', ['sk', 'ant', 'test'].join('-'));
  const now = Math.floor(Date.now() / 1000);
  for (let i = 0; i < 37; i++) await sql.run(`INSERT INTO users (id, email, last_seen_at) VALUES (?, ?, ?)`, [`u${i}`, `u${i}@x.test`, now]);
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at) VALUES ('m', 's', 'u1', 'cowork_user_message', 'cowork', 'otel', 'hi', 'hi', ?)`, [now - 60]);
  for (let i = 0; i < 23; i++) await sql.run(`INSERT INTO analytics_snapshots (id, user_id, snapshot_date, messages_sent) VALUES (?, ?, CURRENT_DATE - 1, 1)`, [`a${i}`, `u${i}`]);
  await sql.run(`INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, status, generated_at) VALUES ('sp', 'u1', 'code_cost_spike', 'high', 'Claude Code spend over the daily limit: $77.77 in 24h', 'u1 spent $77.77', 'open', ?)`, [now]);
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });

it('gives the briefing the active users and not the number of people on record', async () => {
  const { GET } = await import('@/app/api/ai/briefing/route');
  await GET(new NextRequest('http://localhost/api/ai/briefing?force=1'));
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain('activeThisWeek');
  expect(sent[0]).not.toContain('totalUsers');
  expect(sent[0]).not.toMatch(/\b37\b/);
  expect(sent[0]).toContain('totalSnapshots'); // Anthropic's daily figures are in it
  expect(sent[0]).not.toContain('uniqueUsers');
  // Viewers read the briefing, so it is told someone went over the limit and not what they spent.
  expect(sent[0]).toContain('Claude Code spend over the daily limit');
  expect(sent[0]).not.toContain('77.77');
});
