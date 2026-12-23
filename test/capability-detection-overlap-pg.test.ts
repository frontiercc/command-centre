// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A prompt being graded while the hourly figures are made is stamped before they finish and stored
// after. The next hourly run must still look at it, once: a new way of working is never missed.
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const claude = vi.hoisted(() => ({ ids: [] as string[], asked: () => {}, answer: Promise.resolve() }));
vi.mock('@/lib/anthropic/credential', () => ({ getClaudeCredential: async () => 'k' }));
vi.mock('@/lib/anthropic/client', async (orig) => ({
  ...(await orig<typeof import('@/lib/anthropic/client')>()),
  createAnthropicClient: () => ({ messages: { create: async () => {
    claude.asked();
    await claude.answer;
    return { content: [{ type: 'text', text: JSON.stringify(claude.ids.map(event_id => ({
      event_id, tier: 3, task_type: 'autonomous_workflow', capability_creation_candidate: true, confidence: 0.9,
    }))) }] };
  } } }),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  await sql.run(`INSERT INTO users (id, email, display_name, source) VALUES ('u', 'u@test.local', 'U', 'otel')`);
});
afterAll(async () => cleanup?.());

it('finds a prompt that was still being graded when the hourly run finished', async () => {
  const { runClassifierJob } = await import('@/lib/pulse/classifier');
  const { runHourlyAggregation } = await import('@/lib/pulse/aggregator');
  const found = async () => Number((await sql.get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM pulse_events WHERE cowork_message_id = 'm' AND event_type = 'capability_creation'`))!.n);
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, content_preview, occurred_at)
    VALUES ('m', 's', 'u', 'cowork_user_message', 'cowork', 'otel', 'build it', 'build it', ?)`, [Math.floor(Date.now() / 1000) - 60]);

  claude.ids = ['m'];
  let answer = () => {};
  claude.answer = new Promise<void>(r => { answer = r; });
  const asked = new Promise<void>(r => { claude.asked = r; });
  const grading = runClassifierJob();
  await asked;
  await new Promise(r => setTimeout(r, 1100)); // stamps are whole seconds
  await runHourlyAggregation();
  answer();
  await grading;
  expect(await found()).toBe(0);

  await runHourlyAggregation();
  expect(await found()).toBe(1);
  await runHourlyAggregation();
  expect(await found()).toBe(1);

  // Dismissed on the review queue, it stays dismissed, though the next run looks at the prompt again.
  await sql.run(`UPDATE pulse_events SET status = 'dismissed' WHERE cowork_message_id = 'm'`);
  await runHourlyAggregation();
  expect(await sql.all(`SELECT status FROM pulse_events WHERE cowork_message_id = 'm' AND event_type = 'capability_creation'`)).toEqual([{ status: 'dismissed' }]);
});
