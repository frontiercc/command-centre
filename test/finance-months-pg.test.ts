// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The months the spend pages offer: whole under the shorter of the two spend windows, plus closed
// months on FinOps and its trend.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { setConfigValue } from '@/lib/config';
import { finopsMonths, monthToCompare, wholeMonths } from '@/lib/finance/months';
import { buildSpendTrend } from '@/lib/finance/trend';

let sql: TestSql;
let cleanup: () => Promise<void>;
beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
afterAll(async () => cleanup?.());

const at = (iso: string) => Date.parse(iso) / 1000;
const DEC_23 = at('2026-12-23T09:00:00Z');
async function keep(cowork: number, code: number) {
  await setConfigValue('retentionCoworkDays', String(cowork));
  await setConfigValue('retentionCodeDays', String(code));
}
const close = (period: string) => sql.run(
  `INSERT INTO chargeback_periods (period, status, closed_at, snapshot_json) VALUES (?, 'closed', 1, ?)`,
  [period, JSON.stringify({ period, status: 'closed', grandTotalUsd: 7, costCentres: [], unallocated: { totalUsd: 7, users: [{ userId: 'u', displayName: 'U', codeUsd: 7, coworkUsd: 0, totalUsd: 7 }] } })]);

beforeEach(async () => { await sql.run('DELETE FROM chargeback_periods'); await keep(90, 90); });

describe('wholeMonths', () => {
  it('offers this month and each earlier one retention has not started on', async () => {
    expect(await wholeMonths(DEC_23)).toEqual(['2026-12', '2026-11', '2026-10']);
  });
  it('uses the shorter window, whichever it is', async () => {
    await keep(365, 40);
    expect(await wholeMonths(DEC_23)).toEqual(['2026-12']);
    await keep(60, 365);
    expect(await wholeMonths(DEC_23)).toEqual(['2026-12', '2026-11']);
  });
  it('drops a month the moment its first second is past the window', async () => {
    const start = at('2026-10-01T00:00:00Z');
    expect(await wholeMonths(start + 90 * 86_400)).toContain('2026-10');
    expect(await wholeMonths(start + 90 * 86_400 + 1)).not.toContain('2026-10');
  });
  it('always offers this month, and never more than twelve', async () => {
    await keep(7, 7);
    expect(await wholeMonths(DEC_23)).toEqual(['2026-12']);
    await keep(3650, 3650);
    const all = await wholeMonths(DEC_23);
    expect(all).toHaveLength(12);
    expect(all[11]).toBe('2026-01');
  });
});

describe('monthToCompare', () => {
  it('is the month before while it is whole or closed, and none once retention has started on it', async () => {
    expect(await monthToCompare('2026-12', DEC_23)).toBe('2026-11');
    expect(await monthToCompare('2026-10', DEC_23)).toBeNull();
    await close('2026-09');
    expect(await monthToCompare('2026-10', DEC_23)).toBe('2026-09');
  });
});

describe('closed months', () => {
  it('stay on FinOps however old, each once', async () => {
    await close('2025-02'); await close('2026-11');
    expect(await finopsMonths(DEC_23)).toEqual(['2026-12', '2026-11', '2026-10', '2025-02']);
    expect(await wholeMonths(DEC_23)).not.toContain('2025-02');
  });
  it('keep their amount on the trend, with no data for the months between', async () => {
    await close('2026-07');
    const { series } = await buildSpendTrend(DEC_23);
    expect(series.map(p => [p.period, p.usd])).toEqual([
      ['2026-07', 7], ['2026-08', null], ['2026-09', null], ['2026-10', null], ['2026-11', null], ['2026-12', null],
    ]);
  });
  it('without one, the trend starts at the oldest whole month', async () => {
    expect((await buildSpendTrend(DEC_23)).series.map(p => p.period)).toEqual(['2026-10', '2026-11', '2026-12']);
  });
});
