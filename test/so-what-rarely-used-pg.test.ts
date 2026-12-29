// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Work Pulse So What's "hardly used it": activity in every product counts, deactivated people and
// new starters are left out, a Claude seat is priced only for people who use Claude, and the "ever used"
// look-up uses the per-vendor indexes from migration 0056 rather than reading all history.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Pool } from 'pg';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { getWorkFinds } from '@/lib/pulse/cowork/so-what-finds';
import { vendorClause } from '@/lib/dashboard/product-sql';
import { WORK_PULSE_SURFACES } from '@/lib/pulse/work-surfaces';

const NOW = 1_800_000_000;
const DAY = 86400;

let sql: TestSql;
let pool: Pool;
let cleanup: () => Promise<void>;
let seq = 0;

async function prompt(user: string, session: string, daysAgo: number, surface: string, source: string, type = 'cowork_user_message') {
  const id = `m${++seq}`;
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, session, user, type, surface, source, `prompt ${id}`, NOW - daysAgo * DAY]);
}

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  pool = (t.client as unknown as { $client: Pool }).$client;

  const people = ['steady', 'lapsed', 'once', 'gpt-steady', 'gpt-once', 'both', 'dev', 'nobody', 'left'];
  for (const p of people) await sql.run(`INSERT INTO users (id, email, display_name, first_seen_at, deactivated_at) VALUES (?, ?, ?, ?, ?)`, [p, `${p}@test.local`, p, NOW - 400 * DAY, p === 'left' ? NOW - DAY : null]);
  // Claude, two recent sessions: not counted.
  await prompt('steady', 's1', 5, 'cowork', 'otel');
  await prompt('steady', 's2', 10, 'chat', 'compliance');
  // Claude, busy long ago, nothing lately: counted in All and Claude.
  for (let i = 0; i < 5; i++) await prompt('lapsed', `l${i}`, 200 + i, 'cowork', 'otel');
  // First used it three days ago: too new to count.
  await prompt('once', 'o1', 3, 'chat', 'compliance');
  await prompt('once', 'o1', 3, 'chat', 'compliance');
  // ChatGPT, two recent sessions: not counted.
  await prompt('gpt-steady', 'g1', 4, 'cowork', 'chatgpt_chat');
  await prompt('gpt-steady', 'g2', 6, 'cowork', 'chatgpt_work');
  // ChatGPT, used once long ago: counted.
  await prompt('gpt-once', 'g3', 300, 'cowork', 'chatgpt_chat');
  // One Claude session lately and ChatGPT long ago: hardly used either.
  await prompt('both', 'b1', 2, 'cowork', 'otel');
  await prompt('both', 'b2', 400, 'cowork', 'chatgpt_chat');
  await prompt('left', 'x1', 200, 'cowork', 'otel');
  // Tried Cowork once, and codes most days: a busy user, not a wasted seat.
  await prompt('dev', 'd0', 150, 'cowork', 'otel');
  await prompt('dev', 'd3', 9, 'code', 'otel', 'code_user_message');
  await prompt('dev', 'd1', 1, 'code', 'otel', 'code_user_message');
  await prompt('dev', 'd2', 2, 'cowork', 'otel', 'cowork_api_request');
}, 120_000);

afterAll(async () => cleanup());

describe('So What: used it once and hardly since', () => {
  const empty = { rows: [], sessionsByUser: new Map<string, number>(), outputs: new Map(), times: [] };

  it('counts people who hardly use anything, in each view', async () => {
    const count = async (v: 'all' | 'claude' | 'openai') => (await getWorkFinds(v, empty, undefined, NOW)).rarelyUsed;
    // lapsed, gpt-once and both. Not once (three days in), dev (codes most days) or left (deactivated).
    expect(await count('all')).toMatchObject({ page: 'work', people: 3, claudeSeats: 2 });
    expect((await count('claude'))?.people).toBe(1); // lapsed; both's only Claude prompt is two days old, too new
    expect(await count('openai')).toMatchObject({ people: 2, claudeSeats: 0, costAMonth: null }); // gpt-once, both
  });

  it('prices a Claude seat only for the people who use Claude', async () => {
    await sql.run(`INSERT INTO config (key, value) VALUES ('finops_seat_price_monthly', '20')`);
    const r = (await getWorkFinds('all', empty, undefined, NOW)).rarelyUsed;
    expect(r?.costAMonth).toBe(40);
  });

  it('looks up "ever used" in the per-vendor indexes, not by reading every prompt', async () => {
    // The surfaces go in as parameters, as the app sends them.
    const surfaces = `(cm.surface IN ($1, $2) OR cm.surface IS NULL)`;
    const probe = (v: 'claude' | 'openai') => `EXISTS (SELECT 1 FROM cowork_messages cm WHERE cm.user_id = u.id
      AND cm.message_type = 'cowork_user_message' AND ${surfaces} AND ${vendorClause(v, 'cm.')})`;
    const conn = await pool.connect();
    try {
      // The test table is tiny, so the planner would read it whole anyway; ask it not to, to see
      // whether the index can be used at all.
      await conn.query('SET enable_seqscan = off');
      for (const [v, index] of [['claude', 'idx_cowork_wp_people_claude'], ['openai', 'idx_cowork_wp_people_openai']] as const) {
        const { rows } = await conn.query(`EXPLAIN SELECT COUNT(*) FROM users u WHERE ${probe(v)}`, [...WORK_PULSE_SURFACES]);
        const plan = rows.map((r: Record<string, string>) => r['QUERY PLAN']).join('\n');
        expect(plan, `${v} view`).toContain(index);
      }
    } finally {
      await conn.query('RESET enable_seqscan');
      conn.release();
    }
  });
});
