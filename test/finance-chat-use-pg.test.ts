// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// FinOps says Claude Chat isn't included only when it was used that month and no figure gives its spend.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';

let cleanup: () => Promise<void>;
let chatLeftOut: typeof import('@/lib/finance/chat-use').chatLeftOut;
const START = 1_788_000_000;
const END = START + 30 * 86_400;

beforeAll(async () => {
  const t = await createTestDatabase();
  cleanup = t.cleanup;
  ({ chatLeftOut } = await import('@/lib/finance/chat-use'));
  await t.sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@t.local')`);
  const add = (id: string, surface: string, source: string, at: number) => t.sql.run(
    `INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, 'u1', 'cowork_user_message', ?, ?, ?)`, [id, id, surface, source, at]);
  await add('chat', 'chat', 'compliance', START + 10);
  // ChatGPT and Claude Cowork the month before are not Claude Chat.
  await add('gpt', 'cowork', 'chatgpt_chat', START - 10);
  await add('cowork', 'cowork', 'otel', START - 10);
});
afterAll(async () => cleanup());

describe('chatLeftOut', () => {
  it('is true in a month Claude Chat was used with no figure for it', async () => {
    expect(await chatLeftOut(START, END, [])).toBe(true);
    expect(await chatLeftOut(START, END, [{ product: 'cowork' }])).toBe(true);
  });
  it('is false when Anthropic reports its cost, alone or with Cowork', async () => {
    expect(await chatLeftOut(START, END, [{ product: 'chat' }])).toBe(false);
    expect(await chatLeftOut(START, END, [{ product: 'chat_cowork_unified' }])).toBe(false);
  });
  it('is false when nobody used it that month', async () => {
    expect(await chatLeftOut(START - 30 * 86_400, START, [])).toBe(false);
  });
});
