// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Old hourly copies of a person's Developer Pulse figures go after two days, only where a newer
// copy exists; the organisation's, departments' and weekly rows, and anyone's last copy, stay.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const NOW = 1_800_000_000;
const HOUR = 3600;
let sql: TestSql;
let cleanup: () => Promise<void>;
let prune: typeof import('@/lib/pulse/code/aggregator/prune').pruneOldPersonMetrics;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ pruneOldPersonMetrics: prune } = await import('@/lib/pulse/code/aggregator/prune'));
  for (const id of ['active', 'stopped']) await sql.run(`INSERT INTO users (id, email) VALUES (?, ?)`, [id, `${id}@test.local`]);
  const row = (table: string, scope: string, id: string, granularity: string, hoursAgo: number, vendor?: string) => sql.run(
    `INSERT INTO ${table} (${vendor ? 'vendor, ' : ''}scope_type, scope_id, period_start, period_end, granularity, computed_at) VALUES (${vendor ? '?, ' : ''}?, ?, ?, ?, ?, ?)`,
    [...(vendor ? [vendor] : []), scope, id, NOW - hoursAgo * HOUR, NOW, granularity, NOW - hoursAgo * HOUR]);
  for (const hoursAgo of [0, 47, 49, 100]) {
    for (const g of ['rolling', 'rolling_prior', 'rolling_7d']) await row('code_metrics', 'user', 'active', g, hoursAgo);
    await row('code_metrics', 'organisation', 'org', 'rolling_7d', hoursAgo);
    await row('code_metrics', 'function', 'Sales', 'rolling', hoursAgo);
    await row('code_metrics', 'user', 'active', 'week', hoursAgo);
  }
  for (const hoursAgo of [200, 300]) await row('code_metrics', 'user', 'stopped', 'rolling', hoursAgo);
  // A row dated in the future is corrupt, and never stands in for the newest.
  await row('code_metrics', 'user', 'stopped', 'rolling', -5);
  // Each product view keeps its own newest: Claude's is old here, Codex's is not.
  await row('code_metrics_vendor', 'user', 'active', 'rolling', 100, 'claude');
  await row('code_metrics_vendor', 'user', 'active', 'rolling', 100, 'openai');
  await row('code_metrics_vendor', 'user', 'active', 'rolling', 1, 'openai');
});
afterAll(async () => { await cleanup(); });

const hours = async (table: string, where: string) => (await sql.all<{ computed_at: number }>(`SELECT computed_at FROM ${table} WHERE ${where} ORDER BY computed_at DESC`)).map(r => (NOW - r.computed_at) / HOUR);

describe('pruneOldPersonMetrics', () => {
  it('stops at its budget, and a later run carries on', async () => {
    expect(await prune(NOW, { budgetMs: 0 })).toBe(0);
  });

  it('removes what no page can show, and nothing else, in however many batches', async () => {
    expect(await prune(NOW, { batch: 3 })).toBe(8);
    for (const g of ['rolling', 'rolling_prior', 'rolling_7d']) expect(await hours('code_metrics', `scope_id = 'active' AND granularity = '${g}'`)).toEqual([0, 47]);
    expect(await hours('code_metrics', `scope_id = 'stopped'`)).toEqual([-5, 200]);
    expect(await hours('code_metrics', `scope_type = 'organisation'`)).toEqual([0, 47, 49, 100]);
    expect(await hours('code_metrics', `scope_type = 'function'`)).toEqual([0, 47, 49, 100]);
    expect(await hours('code_metrics', `granularity = 'week'`)).toEqual([0, 47, 49, 100]);
    expect(await hours('code_metrics_vendor', `vendor = 'claude'`)).toEqual([100]);
    expect(await hours('code_metrics_vendor', `vendor = 'openai'`)).toEqual([1]);
    expect(await prune(NOW)).toBe(0);
  });
});

describe('the hourly Developer Pulse run', () => {
  it('removes the copies it replaced once they are two days old', async () => {
    const { runCodeHourlyAggregation } = await import('@/lib/pulse/code/aggregator');
    const now = Math.floor(Date.now() / 1000);
    for (const daysAgo of [1, 3]) await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, granularity, computed_at) VALUES ('user', 'active', 1, 2, 'rolling_prior', ?)`, [now - daysAgo * 86400]);
    await sql.run(`DELETE FROM code_metrics WHERE computed_at > ?`, [now]);
    await runCodeHourlyAggregation();
    expect((await sql.all<{ computed_at: number }>(`SELECT computed_at FROM code_metrics WHERE scope_id = 'active' AND granularity = 'rolling_prior' ORDER BY computed_at`)).map(r => r.computed_at)).toEqual([now - 86400]);
  });
});
