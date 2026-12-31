// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Two things that were kept when they should not have been: the names of files linked in a prompt after
// the retention window, and what Ask the data's lookups were asked for, with its reason for declining.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql; let cleanup: () => Promise<void>;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup());
const NOW = Math.floor(Date.now() / 1000);

it('strip mode clears linked files with the prompt, and from prompts already cleared', async () => {
  const { STRIPPED_MARKER } = await import('@/lib/retention/marker');
  await sql.run("INSERT INTO users (id, email) VALUES ('u1', 'ana@example.com')");
  const add = (id: string, days: number, text: string) => sql.run(
    `INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_preview, content_full, synced_resources, occurred_at) VALUES (?, 's', 'u1', 'cowork_user_message', 'cowork', ?, ?, '[{"name":"Payroll.xlsx"}]', ?)`,
    [id, text, text, NOW - days * 86400]);
  await add('old', 200, 'hello'); await add('cleared-before', 200, STRIPPED_MARKER); await add('new', 1, 'hello');
  const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
  await runRetentionCleanup();
  const left = await sql.all<{ id: string }>('SELECT id FROM cowork_messages WHERE synced_resources IS NOT NULL');
  expect(left.map(r => r.id)).toEqual(['new']);
});

describe('the Ask the data log', () => {
  it('keeps the lookup names, never what they were asked for or the reason given', async () => {
    const { logQuestion } = await import('@/lib/ask/log');
    await logQuestion({
      askedBy: 'admin@example.com', question: 'q', page: null, outcome: 'not_answerable', model: 'claude-haiku-5-5', costUsd: 0, durationMs: 1, nowS: NOW, retentionDays: 90,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      lookups: [{ name: 'people', input: { person: 'Ada' } }, { name: 'cannot_answer', input: { reason: 'Nothing here says that.' } }] as unknown as Array<{ name: string }>,
    });
    expect((await sql.get<{ l: string }>('SELECT lookups_json AS l FROM ask_log'))!.l).toBe('[{"name":"people"},{"name":"cannot_answer"}]');
  });
  it('the migration does the same to questions already logged, in order, and leaves the rest', async () => {
    const put = (id: string, l: string) => sql.run("INSERT INTO ask_log (id, asked_at, asked_by, question, lookups_json, outcome, model) VALUES (?, 1, 'a', 'q', ?, 'answered', 'm')", [id, l]);
    await put('m1', '[{"name":"zebra","input":{"person":"Ada"}},{"name":"cannot_answer","input":{"reason":"No."}}]'); await put('m2', '[]');
    await put('m3', '[{"name":"people","input":{"person":"\\u0000"}}]'); await put('m4', '{"input"');
    await sql.exec(fs.readFileSync('lib/db/migrations-pg/0083_ask_log_lookup_names.sql', 'utf8'));
    const of = async (id: string) => JSON.parse((await sql.get<{ l: string }>('SELECT lookups_json AS l FROM ask_log WHERE id = ?', [id]))!.l);
    expect(await of('m1')).toEqual([{ name: 'zebra' }, { name: 'cannot_answer' }]);
    for (const id of ['m2', 'm3', 'm4']) expect(await of(id), id).toEqual([]);
  });
});
