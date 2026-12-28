// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A month where one product cannot be read: the FinOps page gets the rest, with the product named
// and nothing worked out from the part total; closing and exporting refuse. Also, people whose only
// use has no price, and spend with no person on it, in Spend Review's list.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;

vi.mock('@/lib/config', async orig => ({
  ...await orig<typeof import('@/lib/config')>(),
  getAllConfig: async () => ({ chargebackEnabled: true }),
  getConfigValue: async (key: string) => (key.startsWith('retention') ? '3650' : ''),
}));
const admin = { authenticated: true, role: 'admin', userId: 'admin-1', email: 'admin@test.local' };
vi.mock('@/lib/auth/admin-auth', async orig => ({
  ...await orig<typeof import('@/lib/auth/admin-auth')>(),
  getAdminSession: async () => admin,
  requireAdmin: async () => admin,
}));
const logAccess = vi.fn();
vi.mock('@/lib/audit/log', () => ({ logAccess }));

// Two months ago, so the month is always one the pages still offer.
const today = new Date();
const month = (back: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 15));
const PERIOD = month(2).toISOString().slice(0, 7);
const BEFORE = month(3).toISOString().slice(0, 7);
const AT = month(2).getTime() / 1000;
const NOW = month(1).getTime() / 1000;

const code = (id: string, user: string | null, model: string) => sql.run(
  `INSERT INTO code_assistant_meta (id, session_id, user_id, model, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, occurred_at)
   VALUES (?, ?, ?, ?, 1000000, 0, 0, 0, ?)`, [id, `s-${id}`, user, model, AT]);
const cowork = (id: string, user: string, cost: number | null) => sql.run(
  `INSERT INTO cowork_messages (id, session_id, user_id, message_type, model, cost_usd, occurred_at, surface, source)
   VALUES (?, ?, ?, 'cowork_api_request', 'claude-haiku-4-5', ?, ?, 'cowork', 'otel')`, [id, `s-${id}`, user, cost, AT]);
const chatgpt = (id: string, user: string, model: string) => sql.run(
  `INSERT INTO openai_costs (id, user_id, hour_start, product, model, input_tokens, cached_input_tokens, output_tokens, cost_usd, billed_in)
   VALUES (?, ?, ?, 'chatgpt', ?, 1000000, 0, 0, 0, 'usd')`, [id, user, AT, model]);
const codex = (id: string, user: string, model: string) => sql.run(
  `INSERT INTO codex_turns (id, user_id, session_id, model, started_at, uncached_input_tokens, cached_input_tokens, output_tokens)
   VALUES (?, ?, ?, ?, ?, 1000000, 0, 0)`, [id, user, `codex:${id}`, model, AT]);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  for (const id of ['u-code', 'u-cowork', 'u-free', 'u-chat', 'u-codex']) {
    await sql.run(`INSERT INTO users (id, email, display_name, source, department, first_seen_at, last_seen_at) VALUES (?, ?, ?, 'otel', 'Legal', ?, ?)`,
      [id, `${id}@test.local`, id, NOW, NOW]);
  }
  await code('c1', 'u-code', 'claude-haiku-4-5'); // $1
  await code('c2', null, 'claude-haiku-4-5'); // $1, no person on it
  await cowork('w1', 'u-cowork', 4);
  await cowork('w2', 'u-free', null);
  await chatgpt('o1', 'u-chat', 'mystery-chat');
  await codex('x1', 'u-codex', 'mystery-codex');
}, 120_000);
afterAll(async () => cleanup());
beforeEach(() => logAccess.mockClear());

/** Runs `fn` while a table's column cannot be read. */
async function without<T>(table: string, column: string, fn: () => Promise<T>): Promise<T> {
  await sql.exec(`ALTER TABLE ${table} RENAME COLUMN ${column} TO ${column}_gone`);
  try { return await fn(); } finally { await sql.exec(`ALTER TABLE ${table} RENAME COLUMN ${column}_gone TO ${column}`); }
}

const post = async () => {
  const { POST } = await import('@/app/api/finance/chargeback/close/route');
  return POST(new NextRequest('http://localhost/api/finance/chargeback/close', { method: 'POST', body: JSON.stringify({ period: PERIOD }) }));
};

describe('Spend Review people', () => {
  it('lists people whose only use has no price, and keeps spend with no person out of the count', async () => {
    const { buildSpendReviewIndex } = await import('@/lib/finance/spend-review');
    const r = await buildSpendReviewIndex(PERIOD, NOW);
    expect(r.people.map(p => p.userId).sort()).toEqual(['u-chat', 'u-code', 'u-codex', 'u-cowork', 'u-free']);
    expect(r.people.filter(p => p.unpricedOnly).map(p => p.userId).sort()).toEqual(['u-chat', 'u-codex', 'u-free']);
    expect(r.summary.people).toBe(5);
    expect(r.summary.totalUsd).toBeCloseTo(6, 5);
    expect(r.summary.unmatchedUsd).toBeCloseTo(1, 5);
    expect(r.people.reduce((a, p) => a + p.totalUsd, 0) + r.summary.unmatchedUsd!).toBeCloseTo(r.summary.totalUsd, 5);
    expect(r.unpricedModels).toEqual(['mystery-chat', 'mystery-codex']);
  });
});

describe('FinOps people', () => {
  it('leaves spend with no person out of the top spenders, and in the totals', async () => {
    const { buildChargeback } = await import('@/lib/finance/chargeback');
    const r = await buildChargeback(PERIOD, NOW);
    expect(r.leaderboard.map(u => u.userId)).toEqual(['u-cowork', 'u-code']);
    expect(r.grandTotalUsd).toBeCloseTo(6, 5);
    expect(r.unallocated.totalUsd).toBeCloseTo(1, 5);
  });
});

describe('one person\'s review', () => {
  it('names the products they used with no price', async () => {
    const { buildSpendReview } = await import('@/lib/finance/spend-review');
    const notPriced = async (id: string) => (await buildSpendReview(id, PERIOD, NOW)).notPriced;
    expect(await notPriced('u-chat')).toEqual(['chatgpt']); // in an hour with no reply on record
    expect(await notPriced('u-codex')).toEqual(['codex']);
    expect(await notPriced('u-free')).toEqual(['cowork']);
    expect(await notPriced('u-code')).toEqual([]);
  });
});

describe('last month could not be read', () => {
  // A frozen month whose figures are damaged: reading it fails.
  const withBrokenLastMonth = async <T>(fn: () => Promise<T>) => {
    await sql.run(`INSERT INTO chargeback_periods (period, status, closed_at, closed_by, snapshot_json, estimated) VALUES (?, 'closed', ?, 'a', '{broken', 0)`, [BEFORE, NOW]);
    try { return await fn(); } finally { await sql.exec('DELETE FROM chargeback_periods'); }
  };

  it('is told apart from no spend last month, and not kept', async () => {
    const { buildSpendReviewIndex } = await import('@/lib/finance/spend-review');
    const { keepIndex } = await import('@/lib/finance/spend-review-cache');
    const broken = await withBrokenLastMonth(() => buildSpendReviewIndex(PERIOD, NOW));
    expect(broken.summary.priorCouldNotBeRead).toBe(true);
    expect(keepIndex(broken)).toBe(false);
    const fine = await buildSpendReviewIndex(PERIOD, NOW);
    expect(fine.summary).not.toHaveProperty('priorCouldNotBeRead');
    expect(keepIndex(fine)).toBe(true);
  });

  it('is said on FinOps, and that view is not kept either', async () => {
    const { buildChargebackView } = await import('@/lib/finance/chargeback-view');
    const v = await withBrokenLastMonth(() => buildChargebackView(PERIOD));
    expect(v.failed).toContain('lastMonth');
    expect(v.grandTotalUsd).toBeCloseTo(6, 5);
    expect((await buildChargebackView(PERIOD)).failed).not.toContain('lastMonth');
  });
});

describe('Ask the data', () => {
  const ask = async (name: string, input: Record<string, unknown>) => {
    const { runLookup } = await import('@/lib/ask/lookups');
    return (await runLookup(name, { period: PERIOD, ...input }, { request: new NextRequest('http://localhost/api/ask') })).data as Record<string, unknown>;
  };
  it('is told which of a person\'s products had no price', async () => {
    expect(await ask('spend_review_person', { person: 'u-chat' })).toMatchObject({ notPriced: ['chatgpt'], unpricedModels: ['mystery-chat'] });
  });
  it('gets no top spender who is no one, from a month closed earlier either', async () => {
    const { buildChargeback } = await import('@/lib/finance/chargeback');
    const r = await buildChargeback(PERIOD, NOW);
    const old = { ...r, status: 'closed', leaderboard: [{ userId: '(unknown)', displayName: '(unknown)', totalUsd: 1, codeUsd: 1, coworkUsd: 0 }, ...r.leaderboard] };
    await sql.run(`INSERT INTO chargeback_periods (period, status, closed_at, closed_by, snapshot_json, estimated) VALUES (?, 'closed', ?, 'a', ?, 0)`, [PERIOD, NOW, JSON.stringify(old)]);
    const { clearKeptFigures } = await import('@/lib/kept-figures');
    clearKeptFigures();
    try {
      const d = await ask('finops_month', {});
      expect((d.leaderboard as Array<{ userId: string }>).length).toBe(2);
      expect(JSON.stringify(d.leaderboard)).not.toContain('(unknown)');
    } finally { await sql.exec('DELETE FROM chargeback_periods'); clearKeptFigures(); }
  });
});

describe('a product that cannot be read', () => {
  it('shows the rest, names it, and works nothing out from the part total', async () => {
    const { buildChargebackView } = await import('@/lib/finance/chargeback-view');
    const v = await without('codex_turns', 'uncached_input_tokens', () => buildChargebackView(PERIOD));
    expect(v.missing).toEqual(['codex']);
    expect(v.grandTotalUsd).toBeCloseTo(6, 5);
    expect(v.surfaces.codex!.usd).toBeNull();
    expect(v.cacheSavingsUsd).toBeNull();
    expect(v.projection).toBeNull();
    expect(v.insight).toBeNull();
    // Never kept: chargeback/route.ts keeps a view only when nothing failed.
    expect(v.failed).toContain('spend');
  });

  it('leaves Cowork out whole when it cannot be read', async () => {
    const { buildChargebackView } = await import('@/lib/finance/chargeback-view');
    const v = await without('cowork_messages', 'cost_usd', () => buildChargebackView(PERIOD));
    expect(v.missing).toEqual(['cowork']);
    expect(v.grandTotalUsd).toBeCloseTo(2, 5);
    expect(v.surfaces.cowork.usd).toBeNull();
  });

  it('shows the rest when it cannot tell whether OpenAI has sent any', async () => {
    const { buildChargebackView } = await import('@/lib/finance/chargeback-view');
    const v = await without('openai_costs', 'product', () => buildChargebackView(PERIOD));
    expect(v.missing).toEqual(['chatgpt']);
    expect(v.grandTotalUsd).toBeCloseTo(6, 5);
  });

  it('is an error everywhere else, and when nothing can be read', async () => {
    const { buildChargeback } = await import('@/lib/finance/chargeback');
    await expect(without('codex_turns', 'uncached_input_tokens', () => buildChargeback(PERIOD, NOW))).rejects.toThrow();
    await expect(without('openai_costs', 'product', () => buildChargeback(PERIOD, NOW))).rejects.toThrow();
    const whole = await buildChargeback(PERIOD, NOW);
    expect(whole).not.toHaveProperty('missing');
  });

  it('refuses to close or export the month, then closes it once it can be read', async () => {
    const refused = await without('codex_turns', 'uncached_input_tokens', post);
    expect(refused.status).toBe(503);
    expect(await sql.all('SELECT period FROM chargeback_periods')).toEqual([]);
    expect(logAccess).toHaveBeenCalledWith(expect.objectContaining({ action: 'WRITE', outcome: 'failure' }));

    const { GET } = await import('@/app/api/finance/chargeback/export/route');
    const csv = () => GET(new NextRequest(`http://localhost/api/finance/chargeback/export?period=${PERIOD}`));
    expect((await without('codex_turns', 'uncached_input_tokens', csv)).status).toBe(503);
    expect((await csv()).status).toBe(200);

    expect((await post()).status).toBe(200);
  });
});
