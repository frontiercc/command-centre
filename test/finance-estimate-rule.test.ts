// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// One rule for "includes an estimate": any Claude Code spend, on the page, in the summary and in reports.
import { it, expect } from 'vitest';
import { includesEstimate } from '@/lib/finance/estimated';
import { buildInsightFacts } from '@/lib/finance/insights';

const report = (code: number, over: object = {}) => ({
  estimated: false, grandTotalUsd: code + 1, unpricedModels: [], costCentres: [{ name: 'A', totalUsd: code + 1, users: [{ codeUsd: code }] }], unallocated: { totalUsd: 0, users: [] }, ...over,
});

it('is any Claude Code spend, with or without the split by product', () => {
  expect(includesEstimate(report(2))).toBe(true);
  expect(includesEstimate(report(0))).toBe(false);
  expect(includesEstimate(report(0, { surfaces: { code: { usd: 2 } } }))).toBe(true);
  expect(includesEstimate(report(0, { estimated: true }))).toBe(true);
});

it('is the summary\u2019s rule too', () => {
  const facts = (code: number) => buildInsightFacts({ ...report(code), surfaces: { chat: { usd: null }, code: { usd: code }, cowork: { usd: 1 }, total: { usd: code + 1 } }, leaderboard: [] } as never, null, null);
  expect(facts(2).dataQuality.estimated).toBe(true);
  expect(facts(0).dataQuality.estimated).toBe(false);
});
