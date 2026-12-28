// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The days a person used Codex before the last 24 hours, which their usual day is averaged over.
import { describe, it, expect } from 'vitest';

describe('codex_days_before', () => {
  it('counts each day with use once, and neither the last 24 hours nor days off', async () => {
    const { createTestDatabase } = await import('./helpers/db');
    const { sql, cleanup } = await createTestDatabase();
    try {
      const nowS = 1_798_000_000;
      const day = 86400;
      const turn = (user: string, at: number) => sql.run(
        `INSERT INTO codex_turns (id, user_id, session_id, started_at, uncached_input_tokens, output_tokens) VALUES (?, ?, 's', ?, 50, 50)`,
        [`${user}-${at}`, user, at]);
      for (const user of ['part', 'daily', 'new']) {
        await sql.run(`INSERT INTO users (id, email, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?)`, [user, `${user}@example.com`, nowS, nowS]);
        await turn(user, nowS - 60);
      }
      // Two of the six days, one of them twice.
      for (const ago of [2 * day + 60, 2 * day + 600, 5 * day + 60]) await turn('part', nowS - ago);
      // Every day, the very start of the seven included.
      for (let d = 1; d <= 6; d++) await turn('daily', nowS - d * day - 60);
      await turn('daily', nowS - 7 * day);

      const { getOpenAiActivityByPerson } = await import('@/lib/openai/activity-by-person');
      const { codexTokensTimesUsual } = await import('@/lib/anthropic/ai/anomaly-data');
      const by = new Map((await getOpenAiActivityByPerson(nowS)).map(a => [a.user_id, a]));
      expect([...by].map(([id, a]) => [id, a.codex_days_before]).sort()).toEqual([['daily', 6], ['new', 0], ['part', 2]]);
      // 100 tokens today against 300 over two days.
      expect(codexTokensTimesUsual(by.get('part')!)).toBe(0.7);
      expect(codexTokensTimesUsual(by.get('new')!)).toBeNull();
    } finally {
      await cleanup();
    }
  });
});
