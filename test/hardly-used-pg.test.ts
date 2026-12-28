// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People who have hardly used it (So What): counted across every product of the vendor in view,
// without deactivated people or anyone new, and a Claude seat priced only for people who use Claude.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { getHardlyUsed } from '@/lib/pulse/hardly-used';

let price = '50';
vi.mock('@/lib/config', async orig => ({ ...await orig<typeof import('@/lib/config')>(), getConfigValue: async (k: string) => (k === 'finopsSeatPriceMonthly' ? price : '') }));

const DAY = 86_400;
const NOW = 20_600 * DAY + 43_200;
let sql: TestSql;
let cleanup: () => Promise<void>;
let seq = 0;

const person = (id: string, over: { seen?: number; off?: boolean } = {}) =>
  sql.run('INSERT INTO users (id, email, first_seen_at, deactivated_at) VALUES (?, ?, ?, ?)',
    [id, `${id}@test.local`, NOW - (over.seen ?? 200) * DAY, over.off ? NOW - DAY : null]);
const code = (user: string, session: string, daysAgo: number, lastDaysAgo = daysAgo) =>
  sql.run('INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, ?, ?, ?, ?)',
    [session, user, NOW - daysAgo * DAY, NOW - lastDaysAgo * DAY, NOW]);
const prompt = (user: string, session: string, daysAgo: number, surface: string, source: string, type = 'cowork_user_message') =>
  sql.run('INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [`m${++seq}`, session, user, type, surface, source, NOW - daysAgo * DAY]);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  // Tried Claude Code once, nothing since: counted.
  await person('lapsed'); await code('lapsed', 'c1', 80);
  // Tried Claude Code once, in Cowork all the time: not counted.
  await person('cowork-daily'); await code('cowork-daily', 'c2', 80);
  for (let d = 1; d < 6; d++) await prompt('cowork-daily', `w${d}`, d, 'cowork', 'otel');
  // One long Cowork session, picked up on different days: not counted.
  await person('one-long'); await code('one-long', 'c3', 80);
  await prompt('one-long', 'w-long', 3, 'cowork', 'otel'); await prompt('one-long', 'w-long', 9, 'cowork', 'otel');
  // Deactivated, and first seen last week: left out.
  await person('left', { off: true }); await code('left', 'c4', 80);
  await person('new', { seen: 7 }); await code('new', 'c5', 6);
  // Switched off by the daily clean-up for using nothing: exactly who this is about.
  await person('cleaned', { off: true }); await sql.run("UPDATE users SET deactivation_reason = 'stale_otel_auto' WHERE id = 'cleaned'"); await code('cleaned', 'c8', 80);
  // Codex only, one session: counted in All and OpenAI, never as a Claude seat.
  await person('codex-once'); await code('codex-once', 'codex:1', 70);
  // Claude Code once, ChatGPT every day: busy in All, hardly used Claude.
  await person('gpt-daily'); await code('gpt-daily', 'c6', 60);
  for (let d = 1; d < 6; d++) await prompt('gpt-daily', `g${d}`, d, 'cowork', 'chatgpt_chat');
  // Reported by Anthropic on two days, with no prompt recorded: not counted.
  await person('reported'); await code('reported', 'c7', 75);
  for (const d of [4, 5]) await sql.run('INSERT INTO analytics_snapshots (id, user_id, snapshot_date, messages_sent) VALUES (?, ?, ?, 4)',
    [`a${d}`, 'reported', new Date((NOW - d * DAY) * 1000).toISOString().slice(0, 10)]);
  // Never used a coding tool: Work Pulse's page only.
  await person('chat-once'); await prompt('chat-once', 'h1', 70, 'chat', 'compliance');
}, 120_000);
afterAll(async () => cleanup());

describe('getHardlyUsed', () => {
  it('Developer Pulse counts people who tried a coding tool and are not busy in anything else', async () => {
    expect(await getHardlyUsed('code', 'all', NOW)).toMatchObject({ people: 3, claudeSeats: 2, costAMonth: 100 }); // lapsed, cleaned, codex-once
    expect(await getHardlyUsed('code', 'claude', NOW)).toMatchObject({ people: 3, claudeSeats: 3, costAMonth: 150 }); // lapsed, cleaned, gpt-daily
    expect(await getHardlyUsed('code', 'openai', NOW)).toMatchObject({ people: 1, claudeSeats: 0, costAMonth: null }); // codex-once
  });

  it('Work Pulse counts people who tried chat or work, by the same rule', async () => {
    expect(await getHardlyUsed('work', 'claude', NOW)).toMatchObject({ people: 1, claudeSeats: 1 }); // chat-once
    expect(await getHardlyUsed('work', 'openai', NOW)).toBeNull();
  });

  it('gives no cost without a seat price', async () => {
    price = '';
    expect(await getHardlyUsed('code', 'claude', NOW)).toMatchObject({ people: 3, costAMonth: null });
  });
});
