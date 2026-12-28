// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The report's Developer Pulse section: its work mix and tiers cover the same 30 days as its figures.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;

async function session(id: string, daysAgo: number, workType: string, tier: number) {
  await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, 'u1', ?, ?, ?)`, [id, NOW - daysAgo * DAY - 60, NOW - daysAgo * DAY, NOW]);
  // All judged today: only the day the work was done decides.
  await sql.run(`INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, classified_at) VALUES (?, 'u1', ?, ?, 0.9, 'test', ?)`, [id, workType, tier, NOW]);
}
const rolling = (vendor?: string) => sql.run(
  `INSERT INTO ${vendor ? 'code_metrics_vendor (vendor,' : 'code_metrics ('} scope_type, scope_id, period_start, period_end, computed_at, granularity, session_count)
   VALUES (${vendor ? `'${vendor}',` : ''} 'organisation', 'org', ?, ?, ?, 'rolling', 1)`, [NOW - 30 * DAY, NOW, NOW]);

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@example.org')`);
  await rolling();
  await session('in', 5, 'kind-now', 2);
  await session('out', 45, 'kind-before', 3);
}, 180_000);
afterAll(async () => cleanup());

it('leaves out sessions from before the 30 days, and says the window', async () => {
  const { buildCodePulseSection } = await import('@/lib/reports/code-pulse-sections');
  const md = await buildCodePulseSection();
  expect(md).toContain('Every figure covers the last 30 days.');
  expect(md).toContain('Work mix: Kind Now (1).');
  expect(md).toContain('Delegation depth by session: tier 2 (1).');
  expect(md).not.toContain('Before');
});

it('does the same for Claude Code and Codex once both are there', async () => {
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES ('x', 'codex:a', 'u1', 'code_user_message', 'code', 'codex', ?)`, [NOW]);
  await rolling('claude');
  await rolling('openai');
  await session('codex:a', 1, 'codex-now', 1);
  await session('codex:b', 40, 'codex-before', 1);
  const { buildCodePulseSection } = await import('@/lib/reports/code-pulse-sections');
  const md = await buildCodePulseSection();
  expect(md).toContain('Every figure covers the last 30 days.');
  expect(md).toContain('Work mix: Kind Now (1).');
  expect(md).toContain('Work mix: Codex Now (1).');
  expect(md).not.toContain('Before');
});
