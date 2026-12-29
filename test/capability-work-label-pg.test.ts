// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A new way of working is named after the work it was used for, not after the label that says one was made.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  await sql.run(`INSERT INTO users (id, email, display_name, source) VALUES ('u', 'u@test.local', 'U', 'otel')`);
});
afterAll(async () => cleanup?.());

async function prompt(id: string, session: string, task: string, tier: number, candidate = 0, status = 'classified'): Promise<number> {
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, occurred_at)
    VALUES (?, ?, 'u', 'cowork_user_message', 'cowork', 'otel', 'p', 1700000000)`, [id, session]);
  const row = await sql.get<{ id: number }>(`INSERT INTO pulse_classifications
    (cowork_message_id, user_id, tier, task_type, capability_creation_candidate, classifier_status, classifier_confidence, classifier_model, classified_at)
    VALUES (?, 'u', ?, ?, ?, ?, 0.9, 'test-model', 1700000000) RETURNING id`, [id, tier, task, candidate, status]);
  return Number(row!.id);
}

it('uses the label of the deepest work in the session, and the given one when there is no other', async () => {
  const { detectCapabilityCreation } = await import('@/lib/pulse/events/capability');
  await prompt('a1', 'a', 'basic_drafting', 1);
  await prompt('a2', 'a', 'basic_drafting', 1);
  await prompt('a3', 'a', 'structured_report', 3);
  const inWork = await prompt('a4', 'a', 'capability_creation', 3, 1);
  // A grading that failed says nothing about the work, whatever tier it was stored with.
  await prompt('b0', 'b', 'summarisation', 3, 0, 'failed');
  const alone = await prompt('b1', 'b', 'capability_creation', 3, 1);
  const named = await prompt('c1', 'c', 'analysis', 3, 1);
  await detectCapabilityCreation([inWork, alone, named]);
  const title = async (id: string) =>
    (await sql.get<{ title: string }>(`SELECT title FROM pulse_events WHERE cowork_message_id = ?`, [id]))!.title.toLowerCase();
  expect(await title('a4')).toContain('structured report');
  expect(await title('b1')).toContain('capability creation');
  expect(await title('c1')).toContain('analysis');
});

it('stores what the person typed, not the text added around it', async () => {
  const { detectCapabilityCreation } = await import('@/lib/pulse/events/capability');
  const typed = await prompt('w1', 'w', 'analysis', 3, 1);
  const none = await prompt('w2', 'w', 'analysis', 3, 1);
  const wrapper = `<artifact-view-context artifact="a">{"context":"${'x'.repeat(400)}"}</artifact-view-context>`;
  const set = (id: string, text: string) => sql.run('UPDATE cowork_messages SET content_full = ?, content_preview = ? WHERE id = ?', [text, text.slice(0, 250), id]);
  await set('w1', `${wrapper} Build a deal tracker`);
  await set('w2', wrapper);
  await detectCapabilityCreation([typed, none]);
  const body = async (id: string) => (await sql.get<{ body: string }>(`SELECT body FROM pulse_events WHERE cowork_message_id = ?`, [id]))!.body;
  expect(await body('w1')).toBe('Tier 3 session flagged as a potential new capability. Prompt: "Build a deal tracker"');
  expect(await body('w2')).not.toContain('Prompt:');
});
