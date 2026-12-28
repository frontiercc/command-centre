// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The hourly figures are saved many rows to a statement. The rows must be the
// ones a row at a time would save, more than one statement's worth included,
// and one bad row must still be reported with the rows before it saved.
import { it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import type { PulseMetric } from '@/lib/pulse/aggregator/write-metric';
import type { CodeMetric } from '@/lib/pulse/code/aggregator/write-metric';

let sql: TestSql;
let cleanup: () => Promise<void>;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); }, 180_000);
afterAll(async () => cleanup());
beforeEach(async () => {
  await sql.exec('DELETE FROM pulse_metrics; DELETE FROM pulse_metrics_vendor; DELETE FROM code_metrics; DELETE FROM code_metrics_vendor;');
});

const client = async () => (await import('@/lib/db/client')).getTypedClient();
/** Every column but the row's number and the second it was saved. */
const rowsOf = async (table: string) => (await sql.all<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY granularity, scope_type, scope_id`))
  .map(({ id: _id, computed_at: _at, ...rest }) => rest);

const N = 1203; // three statements
const pulse = (granularity: 'rolling' | 'week', vendor?: 'claude' | 'openai'): PulseMetric[] => Array.from({ length: N }, (_, i) => ({
  vendor, granularity, scopeType: i % 7 === 0 ? 'function' : 'user', scopeId: `p${i}`, periodStart: 1_000_000, periodEnd: 1_600_000 + i,
  oti: i % 3 ? i / 7 : null, dds: i % 5 ? 1 + i / N : null, psr: i % 2 ? i : null, ors: i % 7 === 0 ? i / 11 : null,
  tier1Count: i, tier2Count: i * 2, tier3Count: i * 3, eventCount: i * 6,
  ...(i % 4 === 0 ? { orsBreadth: 0.1, orsOverlap: 0.2, orsPropagation: null, otiEarlyRead: true, otiActiveDays: 3, metricVersion: 2 } : {}),
}));
const code = (granularity: CodeMetric['granularity'], vendor?: CodeMetric['vendor']): CodeMetric[] => Array.from({ length: N }, (_, i) => ({
  vendor, granularity, scopeType: 'user', scopeId: `p${i}`, periodStart: 1_000_000, periodEnd: 1_600_000,
  metrics: {
    spendUsd: i % 3 ? i / 7 : null, inputTokens: 3_000_000_000 + i, outputTokens: i, cacheHitRatio: i % 2 ? i / N : null,
    autonomyRatio: i % 5 ? i / 3 : null, sessionCount: i, repoCount: i % 4, commitCount: i % 9, frictionIndex: null,
  },
  skillLeverage: i % 2 ? 0.25 : null,
  otel: { activeTimeUserS: i, activeTimeCliS: 3_000_000_000, linesAdded: i, linesRemoved: 1, prCount: 2, editAccept: 3, editReject: 4 },
}));

it.each([['pulse_metrics', undefined], ['pulse_metrics_vendor', 'claude']] as const)('%s: a batch saves what a row at a time saves', async (table, vendor) => {
  const { writeMetrics } = await import('@/lib/pulse/aggregator/write-metric');
  const c = await client();
  const rows = [...pulse('rolling', vendor), ...pulse('week', vendor)];
  for (const r of rows) await writeMetrics(c, [r]);
  const one = await rowsOf(table);
  await sql.exec(`DELETE FROM ${table}`);
  await writeMetrics(c, rows);
  expect(one).toHaveLength(2 * N);
  expect(await rowsOf(table)).toEqual(one);

  // The same week again replaces its rows; a rolling row is always a new one.
  await writeMetrics(c, pulse('week', vendor).map(r => ({ ...r, eventCount: r.eventCount + 1, oti: 9 })));
  const after = await sql.all<{ granularity: string; n: number; s: number; o: number }>(
    `SELECT granularity, COUNT(*) AS n, SUM(event_count) AS s, MIN(oti) AS o FROM ${table} GROUP BY 1 ORDER BY 1`);
  const sum = pulse('week').reduce((n, r) => n + r.eventCount, 0);
  expect(after.map(r => [r.granularity, Number(r.n), Number(r.s)])).toEqual([['rolling', N, sum], ['week', N, sum + N]]);
  expect(Number(after[1].o)).toBe(9);
}, 120_000);

it.each([['code_metrics', undefined], ['code_metrics_vendor', 'openai']] as const)('%s: a batch saves what a row at a time saves', async (table, vendor) => {
  const { writeCodeMetrics } = await import('@/lib/pulse/code/aggregator/write-metric');
  const c = await client();
  for (const g of ['rolling', 'rolling_prior', 'week'] as const) for (const r of code(g, vendor)) await writeCodeMetrics(c, [r]);
  const one = await rowsOf(table);
  await sql.exec(`DELETE FROM ${table}`);
  for (const g of ['rolling', 'rolling_prior', 'week'] as const) await writeCodeMetrics(c, code(g, vendor));
  expect(one).toHaveLength(3 * N);
  expect(await rowsOf(table)).toEqual(one);

  await writeCodeMetrics(c, code('week', vendor).map(r => ({ ...r, metrics: { ...r.metrics, commitCount: 77 } })));
  expect(await sql.all(`SELECT DISTINCT commit_count FROM ${table} WHERE granularity = 'week'`)).toEqual([{ commit_count: 77 }]);
  expect((await rowsOf(table)).length).toBe(3 * N);
}, 120_000);

it('reports a row Postgres refuses, with the rows before it saved', async () => {
  const { writeMetrics } = await import('@/lib/pulse/aggregator/write-metric');
  const rows = pulse('rolling').slice(0, 10);
  rows[6] = { ...rows[6], tier1Count: 3_000_000_000 }; // past what the column holds
  await expect(writeMetrics(await client(), rows)).rejects.toThrow();
  expect(await sql.all('SELECT scope_id FROM pulse_metrics ORDER BY id')).toEqual(rows.slice(0, 6).map(r => ({ scope_id: r.scopeId })));
});

it('saves what was worked out before a failure, and reports the failure', async () => {
  const { collectAndSave } = await import('@/lib/db/save-in-batches');
  const saved: number[] = [];
  await expect(collectAndSave<number>(async rows => { saved.push(...rows); }, async (add) => {
    await add(1); await add(2);
    throw new Error('the figures could not be worked out');
  })).rejects.toThrow('the figures could not be worked out');
  expect(saved).toEqual([1, 2]);
});
