// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse So What, from stored sessions: a Codex session has measured time of its own, and
// Claude Code and Codex sessions are each timed against their own.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);
const T = NOW - 5 * 86_400;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  for (const id of ['d1', 'd2', 'd3', 's1', 's2', 's3']) {
    await sql.run(`INSERT INTO users (id, email) VALUES (?, ?)`, [id, `${id}@t.local`]);
  }
});
afterAll(async () => cleanup());

describe('So What times each coding tool against itself', () => {
  it('measures a Codex session from its prompts and actions', async () => {
    const { rollupCodeSessionStats } = await import('@/lib/pulse/code/aggregator/session-rollup');
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at, ingested_at) VALUES ('m1', 'codex:m', 'd1', 'code_user_message', 'code', 'codex', ?, ?)`, [T, NOW]);
    await sql.run(`INSERT INTO codex_actions (id, user_id, session_id, commit_count, occurred_at) VALUES ('a1', 'd1', 'codex:m', 0, ?), ('a2', 'd1', 'codex:m', 0, ?)`, [T + 120, T + 300]);
    await rollupCodeSessionStats();
    expect(await sql.get<{ active_secs: number }>(`SELECT active_secs FROM code_session_stats WHERE session_id = 'codex:m'`)).toMatchObject({ active_secs: 300 });
  });

  it('offers no standard skill where the groups only prefer different tools', async () => {
    const { getFinds } = await import('@/lib/pulse/code/so-what-finds');
    const add = async (who: string, prefix: string, tier: number, count: number, mins: number) => {
      for (let i = 0; i < count; i++) {
        const id = `${prefix}${who}-${i}`;
        await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, active_secs, computed_at) VALUES (?, ?, ?, ?, ?, ?)`, [id, who, T, T, mins * 60, NOW]);
        await sql.run(`INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, classified_at) VALUES (?, ?, 'feature', ?, 0.9, 'm', 'classified', ?)`, [id, who, tier, NOW]);
      }
    };
    for (const n of [1, 2, 3]) {
      await add(`d${n}`, 'codex:', 3, 8, 10);
      await add(`d${n}`, 'cc-', 3, 4, 60);
      await add(`s${n}`, 'codex:', 1, 4, 10);
      await add(`s${n}`, 'cc-', 1, 8, 60);
    }
    expect((await getFinds('all')).jobs).toEqual([]);
    // The first group now finishes quicker in Claude Code itself: a find, in hours from both tools.
    await sql.run(`UPDATE code_session_stats SET active_secs = 1200 WHERE session_id LIKE 'cc-d%'`);
    const [j] = (await getFinds('all')).jobs;
    expect(j).toMatchObject({ workType: 'feature', compared: ['claude_code', 'codex'], people: 6 });
    expect(j.hoursAMonth).toBeCloseTo((24 * 40) / 60);
  });
});
