// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Chargeback rollup engine — attributes measured Code + Cowork API spend to
 * departments ("cost centres") for a given calendar-month period, plus
 * ChatGPT and Codex spend when OpenAI's Compliance API is connected (priced from
 * tokens at OpenAI's USD rates, exactly as Work Pulse and Developer Pulse
 * price them: lib/openai/spend.ts). Each person's total is all four; the
 * report also carries a Claude / OpenAI split.
 *
 * Money never gets fabricated: a model with no rate entry contributes $0 but
 * is surfaced in `unpricedModels` (never silently priced at $0 and hidden).
 * A spending user with no department (or no `users` row at all) lands in
 * `unallocated` rather than being dropped, so the report always reconciles:
 * `grandTotalUsd === Σ costCentres.totalUsd + unallocated.totalUsd` (±0.005).
 */
import { coworkUsageIn } from '@/lib/pulse/cowork/usage-daily';
import { codeUsageIn } from '@/lib/pulse/code/usage-daily';
import { sql, type SQL } from 'drizzle-orm';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { getTypedClient } from '@/lib/db/client';
import { monthBounds, isCurrentMonth } from '@/lib/finance/period';
import { priceTokens, getCodeModelRates, spendIsPartlyEstimated, normalizeModelId, type ModelRates } from '@/lib/pulse/code/rates';
import { valueChatgptCost } from '@/lib/openai/cost-value';
import { resolveDeptToCentre } from '@/lib/finance/cost-centres';
import { rawAll, type Executes } from '@/lib/db/raw';
import { logError } from '@/lib/api/errors';
import { UNMATCHED_USER_ID } from '@/lib/finance/unmatched';
import type { SpendReviewSurface } from '@/lib/finance/spend-review-format';

export interface ChargebackUser {
  userId: string;
  displayName: string;
  codeUsd: number;
  coworkUsd: number;
  /** ChatGPT (Chat and Work) and Codex, at OpenAI's USD token rates. Absent on closed snapshots from before OpenAI. */
  chatgptUsd?: number;
  codexUsd?: number;
  totalUsd: number;
  /** Per-user Code token totals (exact, includes unpriced-model usage). */
  tokens: CodeTokens;
  /** Used something this month and none of it had a price, so the zeros are not measured spend. Absent on older closed snapshots. */
  unpricedOnly?: true;
}

export interface ChargebackCentre {
  name: string;
  code: string | null;
  totalUsd: number;
  codeUsd: number;
  coworkUsd: number;
  chatgptUsd?: number;
  codexUsd?: number;
  users: ChargebackUser[];
}

/** Org-total Code token counts over the period (exact — even for unpriced models). */
export interface CodeTokens {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface ChargebackReport {
  period: string;
  periodStart: number;
  periodEnd: number;
  monthToDate: boolean;
  status: 'open' | 'closed';
  closedAt: number | null;
  grandTotalUsd: number;
  estimated: boolean;
  unpricedModels: string[];
  coworkCostCoverage: { withCost: number; total: number };
  /** Org-total Code token breakdown (exact, includes unpriced-model tokens). */
  codeTokens: CodeTokens;
  /**
   * List-rate ESTIMATE of $ saved by cache reads vs paying full input rate,
   * Claude Code's, Claude Cowork's and (with OpenAI connected) ChatGPT's and Codex's cached input.
   * NOT part of grandTotalUsd (informational). null when any priced model
   * seen lacks a cache-read rate (never fabricated).
   */
  cacheSavingsUsd: number | null;
  costCentres: ChargebackCentre[];
  unallocated: { totalUsd: number; users: ChargebackUser[] };
  /** By-surface spend + token summary (Chat/Code/Cowork). */
  surfaces: SurfaceSummary;
  /**
   * Top 10 spenders by totalUsd DESC across ALL cost centres + unallocated.
   * Derived from the already-built per-user objects (single-source — no new
   * query, no re-summation). Zero-spend users, and spend with no person on it, are excluded.
   */
  leaderboard: LeaderboardEntry[];
  /**
   * Claude / OpenAI split of grandTotalUsd. Absent when OpenAI's Compliance API has
   * never sent a ChatGPT cost record or a Codex turn (and on old snapshots).
   */
  vendors?: { claudeUsd: number; openaiUsd: number };
  /** ChatGPT and Codex models seen with no rate: their usage is not in any figure. */
  openaiUnpricedModels?: string[];
  /**
   * Products that could not be read, so every total here is short of them. Only with
   * `allowMissing`; never on a closed month's snapshot.
   */
  missing?: SpendReviewSurface[];
}

export interface LeaderboardEntry {
  userId: string;
  displayName: string;
  totalUsd: number;
  codeUsd: number;
  coworkUsd: number;
  chatgptUsd?: number;
  codexUsd?: number;
}

/**
 * How a surface's `usd` figure was derived:
 * - 'actual'   — measured spend, e.g. Cowork's stored per-request `cost_usd`.
 * - 'estimate' — priced from token counts via list-rate model tables, e.g. Code.
 * - 'dormant'  — surface not yet captured/priced (Chat, Phase B).
 * - 'openai_rates' — ChatGPT and Codex: tokens priced at OpenAI's USD rates
 *   for token-based Enterprise contracts.
 */
export type SurfaceBasis = 'actual' | 'estimate' | 'dormant' | 'openai_rates';

export interface SurfaceSpend {
  usd: number | null;
  tokens: CodeTokens;
  basis: SurfaceBasis;
}

export interface SurfaceSummary {
  chat: SurfaceSpend;
  code: SurfaceSpend;
  cowork: SurfaceSpend;
  /** Present only with OpenAI data (see ChargebackReport.vendors). */
  chatgpt?: SurfaceSpend;
  codex?: SurfaceSpend;
  total: { usd: number; tokens: CodeTokens };
}

interface MutableUser {
  userId: string;
  displayName: string;
  codeUsd: number;
  coworkUsd: number;
  chatgptUsd: number;
  codexUsd: number;
  tokens: CodeTokens;
  /** Some of their use had no price. */
  unpriced?: boolean;
  /** Spend per part of the month, for a person who moved department (department sync). */
  segs?: Map<number, SegSpend>;
}

interface SegSpend { codeUsd: number; coworkUsd: number; chatgptUsd: number; codexUsd: number; tokens: CodeTokens }

/** A department move during the month: before changedAt the person was in `from`, after it in `to`. */
interface Move { changedAt: number; from: string; to: string }

/**
 * One entry per person: a person who moved department during the month has a
 * part in each department's list, and these add their parts back together.
 * Used wherever spend is read per person rather than per department.
 */
export function mergeUsersById(users: ChargebackUser[]): ChargebackUser[] {
  const byId = new Map<string, ChargebackUser>();
  for (const u of users) {
    const prev = byId.get(u.userId);
    if (!prev) { byId.set(u.userId, { ...u, tokens: { ...u.tokens } }); continue; }
    prev.codeUsd += u.codeUsd;
    prev.coworkUsd += u.coworkUsd;
    if (u.chatgptUsd !== undefined) prev.chatgptUsd = (prev.chatgptUsd ?? 0) + u.chatgptUsd;
    if (u.codexUsd !== undefined) prev.codexUsd = (prev.codexUsd ?? 0) + u.codexUsd;
    prev.totalUsd += u.totalUsd;
    prev.tokens.input += u.tokens.input;
    prev.tokens.output += u.tokens.output;
    prev.tokens.cacheWrite += u.tokens.cacheWrite;
    prev.tokens.cacheRead += u.tokens.cacheRead;
  }
  return [...byId.values()];
}

/**
 * Resolve the effective user_id key + fallback display name for a possibly-
 * NULL user_id column. NULL user_id rows are pooled under a single synthetic
 * key so their spend still reconciles under Unallocated.
 */
const NULL_USER_KEY = '__null_user__';

/** Rows every period's report reads the same way: fetched once and shared when one request builds several periods. */
export interface ChargebackLookups {
  rates: ModelRates;
  deptByUserId: Map<string, { displayName: string | null; department: string | null }>;
  deptToCentre: Awaited<ReturnType<typeof resolveDeptToCentre>>;
  /** Whether OpenAI has ever sent a ChatGPT cost record / a Codex turn (null: could not be read), and whether its products are shown. */
  openai: { chatgpt: boolean | null; codex: boolean | null; shown: boolean };
}

/**
 * Pass the same object to several buildChargeback calls in one request (this
 * month and last month, say) and the lookups are read once, on first need.
 * Never kept beyond the request that made it.
 */
export interface ChargebackShared {
  lookups?: Promise<ChargebackLookups>;
}

async function loadLookups(db: Executes): Promise<ChargebackLookups> {
  // One that cannot be read is null, for buildChargeback to refuse or to name.
  const seen = (what: string, query: SQL): Promise<boolean | null> => rawAll<{ seen: boolean }>(db, query)
    .then(r => r[0]?.seen === true)
    .catch(err => { logError(`chargeback: ${what}`, err); return null; });
  const [rates, userRows, deptToCentre, chatgpt, codex, shown] = await Promise.all([
    getCodeModelRates(),
    rawAll<{ id: string; display_name: string | null; department: string | null }>(
      db, sql`SELECT id, display_name, department FROM users`),
    resolveDeptToCentre(),
    seen('chatgpt', sql`SELECT EXISTS (SELECT 1 FROM openai_costs WHERE product = 'chatgpt') AS seen`),
    seen('codex', sql`SELECT EXISTS (SELECT 1 FROM codex_turns) AS seen`),
    openaiShown(),
  ]);
  const deptByUserId = new Map<string, { displayName: string | null; department: string | null }>();
  for (const row of userRows) {
    deptByUserId.set(row.id, { displayName: row.display_name, department: row.department });
  }
  return { rates, deptByUserId, deptToCentre, openai: { chatgpt, codex, shown } };
}

type CodeSpendRow = {
  user_id: string | null;
  model: string | null;
  i: number | string | null;
  o: number | string | null;
  cw: number | string | null;
  cr: number | string | null;
  seg: number | string | null;
};

type CoworkSpendRow = { user_id: string | null; c: number | string | null; uncosted: number | string | null; seg: number | string | null };

export async function buildChargeback(
  period: string,
  nowS: number = Math.floor(Date.now() / 1000),
  shared: ChargebackShared = {},
  /**
   * Only these people's spend: for a page that shows one person or one department
   * (lib/finance/month-spend.ts), so it reads their rows rather than the whole
   * organisation's. The totals then cover these people only.
   *
   * allowMissing: a product that cannot be read is left out and named in `missing`, for the FinOps
   * page alone. Everywhere else (closing a month, the CSV, reports, alerts) it is an error, so a part
   * total is never frozen, exported or compared.
   */
  opts: { userIds?: string[]; allowMissing?: boolean } = {},
): Promise<ChargebackReport> {
  const db = await getTypedClient();
  const only = opts.userIds;
  const idList = only ? (only.length ? sql.join(only.map(id => sql`${id}`), sql`, `) : sql`NULL`) : null;
  const coworkUsers = { nowS, ...(idList ? { rawWhere: sql`m.user_id IN (${idList})`, summaryWhere: sql`user_id IN (${idList})` } : {}) };
  const forUsers = (col: string) => only
    ? sql` AND ${sql.raw(col)} IN (${only.length ? sql.join(only.map(id => sql`${id}`), sql`, `) : sql`NULL`})`
    : sql``;

  // Period lock: a CLOSED period returns its immutable snapshot VERBATIM,
  // short-circuiting BEFORE any spend query — never recomputes. snapshot_json
  // stayed `text()` on Postgres, so it comes back as a JSON string
  // and JSON.parse is correct without jsonb handling.
  const closedRows = await rawAll<{ status: string; snapshot_json: string | null }>(
    db,
    sql`SELECT status, snapshot_json FROM chargeback_periods WHERE period = ${period}`
  );
  const closedRow = closedRows[0];
  if (closedRow?.status === 'closed' && closedRow.snapshot_json) {
    return JSON.parse(closedRow.snapshot_json) as ChargebackReport; // immutable — never recompute
  }

  const { start, end } = monthBounds(period);

  // --- Stage 1: the lookups (shared across periods) and this month's department moves, together ---
  // Department moves during the month (department sync, migration 0049). A
  // move recorded by the directory splits the person's spend at the move: the
  // part before counts to the old department, the part after to the new one.
  // A person with a manual change this month is not split: a manual
  // department applies to the whole open month. With no moves (the usual
  // case) every query below is exactly as before.
  shared.lookups ??= loadLookups(db);
  const [lookups, moveRows] = await Promise.all([
    shared.lookups,
    rawAll<{ user_id: string; changed_at: number | string; from_department: string | null; to_department: string | null }>(
      db,
      sql`SELECT user_id, changed_at, from_department, to_department
         FROM department_history
         WHERE is_move = 1 AND user_id IS NOT NULL AND changed_at >= ${start} AND changed_at < ${end}
           AND user_id NOT IN (SELECT user_id FROM department_history
                               WHERE source = 'manual' AND user_id IS NOT NULL AND changed_at >= ${start} AND changed_at < ${end})
         ORDER BY user_id, changed_at`
    ),
  ]);
  const { rates, deptByUserId, deptToCentre } = lookups;
  const moves = new Map<string, Move[]>();
  for (const r of moveRows) {
    if (!r.from_department || !r.to_department) continue;
    const list = moves.get(r.user_id) ?? [];
    list.push({ changedAt: Number(r.changed_at), from: r.from_department, to: r.to_department });
    moves.set(r.user_id, list);
  }
  const moverIds = [...moves.keys()];
  /** Which part of the month a row falls in: the number of moves at or before its time; 0 for everyone else. */
  const segOf = (table: string, timeCol: string) => moverIds.length === 0
    ? sql`0`
    : sql`CASE WHEN ${sql.raw(table)}.user_id IN (${sql.join(moverIds.map(id => sql`${id}`), sql`, `)})
              THEN (SELECT COUNT(*) FROM department_history h
                    WHERE h.user_id = ${sql.raw(table)}.user_id AND h.is_move = 1
                      AND h.changed_at >= ${start} AND h.changed_at <= ${sql.raw(table)}.${sql.raw(timeCol)})
              ELSE 0 END`;

  // ChatGPT and Codex count only when OpenAI has sent some and they are shown
  // (hidden on the OpenAI panel, FinOps reads as Claude-only; a closed period keeps its snapshot).
  // Null: it could not be told, so both are read below and either named if that fails too.
  const { chatgpt: chatgptSeen, codex: codexSeen, shown: openaiOn } = lookups.openai;
  if (openaiOn && !opts.allowMissing && (chatgptSeen === null || codexSeen === null)) {
    throw new Error(`Chargeback for ${period}: ChatGPT and Codex spend could not be read`);
  }
  const hasOpenAi = openaiOn && (chatgptSeen !== false || codexSeen !== false);

  // --- Stage 2: every spend read for the month, together ---
  // Policy B: SUM() of integer columns comes back as bigint, and SUM(cost_usd)
  // over `numeric` as a STRING, from a raw pg query. Every total is
  // Number()-coerced where it is read below, before any arithmetic or being
  // handed to priceTokens: a string here would corrupt the token totals, the
  // priced spend and the reconciliation invariant.
  //
  // The Cowork reads exclude Claude in Office rows (product IS NOT NULL):
  // Office sends no cost, so it would add tokens without spend to the Cowork
  // tile and look like uncosted Cowork requests. Office spend is a separate
  // estimate (lib/finance/office-spend.ts), never part of these totals.
  //
  // ChatGPT and Codex (OpenAI Compliance API) use the same pricing as
  // lib/openai/spend.ts: ChatGPT is the tokens in OpenAI's hourly cost records
  // (product 'chatgpt'; Codex cost records are left out, since Codex is priced
  // per turn), Codex each turn's tokens, both from the rates table.
  type OpenAiRow = {
    user_id: string | null; model: string | null;
    inp: number | string | null; cached: number | string | null; outp: number | string | null;
    // ChatGPT only: a group of records with no token split, valued at OpenAI's figure.
    no_split?: boolean; reported?: number | string | null; unknown_usd?: number | string | null;
    seg?: number | string | null;
  };
  const failures = new Map<SpendReviewSurface, unknown>();
  const read = <T>(product: SpendReviewSurface, rows: Promise<T[]>): Promise<T[]> => !opts.allowMissing ? rows
    : rows.catch(err => { logError(`chargeback: ${product}`, err); failures.set(product, err); return []; });
  const [codeRows, coworkSpendRows, coworkTokenRows, chatgptRows, codexRows] = await Promise.all([
    // Code tokens per (user_id, model).
    // From the daily totals (lib/pulse/code/usage-daily.ts) when nobody moved department this
    // month; a move splits a person's spend at its exact time, so those months read the calls.
    read('code', moverIds.length > 0
      ? rawAll<CodeSpendRow>(
          db,
          sql`SELECT user_id, model,
                    SUM(input_tokens) AS i, SUM(output_tokens) AS o,
                    SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr,
                    ${segOf('code_assistant_meta', 'occurred_at')} AS seg
             FROM code_assistant_meta
             WHERE occurred_at >= ${start} AND occurred_at < ${end}${forUsers('user_id')}
             GROUP BY user_id, model, seg`
        )
      : rawAll<CodeSpendRow>(
          db,
          sql`SELECT NULLIF(user_id, '') AS user_id, NULLIF(model, '') AS model,
                    SUM(input_tokens) AS i, SUM(output_tokens) AS o,
                    SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr, 0 AS seg
             FROM (${codeUsageIn(start, end, { nowS, ...(only ? { rawWhere: sql`m.user_id IN (${only.length ? sql.join(only.map(id => sql`${id}`), sql`, `) : sql`NULL`})`, summaryWhere: sql`user_id IN (${only.length ? sql.join(only.map(id => sql`${id}`), sql`, `) : sql`NULL`})` } : {}) })}) u
             GROUP BY NULLIF(user_id, ''), NULLIF(model, '')`
        )),
    // Cowork spend per user: from the daily totals (lib/pulse/cowork/usage-daily.ts) unless someone
    // moved department this month, when the calls are read so the move splits at its exact time.
    read('cowork', moverIds.length > 0
      ? rawAll<CoworkSpendRow>(
          db,
          sql`SELECT user_id, COALESCE(SUM(cost_usd), 0) AS c, COUNT(*) - COUNT(cost_usd) AS uncosted, ${segOf('cowork_messages', 'occurred_at')} AS seg
             FROM cowork_messages
             WHERE message_type = 'cowork_api_request' AND product IS NULL AND occurred_at >= ${start} AND occurred_at < ${end}${forUsers('user_id')}
             GROUP BY user_id, seg`
        )
      : rawAll<CoworkSpendRow>(
          db,
          sql`SELECT NULLIF(user_id, '') AS user_id, COALESCE(SUM(cost_usd), 0) AS c, SUM(calls) - SUM(costed) AS uncosted, 0 AS seg
             FROM (${coworkUsageIn(start, end, coworkUsers)}) u
             WHERE product = ''
             GROUP BY NULLIF(user_id, '')`
        )),
    // Cowork token totals and cost coverage (calls, calls with a cost) per model, from the daily totals.
    read('cowork', rawAll<{ model: string | null; calls: number | string | null; costed: number | string | null; i: number | string | null; o: number | string | null; cw: number | string | null; cr: number | string | null }>(
      db,
      sql`SELECT NULLIF(model, '') AS model, SUM(calls) AS calls, SUM(costed) AS costed, SUM(input_tokens) AS i, SUM(output_tokens) AS o,
                SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr
         FROM (${coworkUsageIn(start, end, coworkUsers)}) u
         WHERE product = ''
         GROUP BY NULLIF(model, '')`
    )),
    hasOpenAi
      ? read('chatgpt', rawAll<OpenAiRow>(db, sql`
          SELECT user_id, model, (input_tokens + cached_input_tokens + output_tokens = 0) AS no_split,
                 SUM(input_tokens) AS inp, SUM(cached_input_tokens) AS cached, SUM(output_tokens) AS outp,
                 SUM(cost_usd) AS reported, SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unknown_usd,
                 ${segOf('openai_costs', 'hour_start')} AS seg
          FROM openai_costs
          WHERE product = 'chatgpt' AND hour_start >= ${start} AND hour_start < ${end}${forUsers('user_id')}
          GROUP BY user_id, model, no_split, seg`))
      : Promise.resolve([] as OpenAiRow[]),
    hasOpenAi
      ? read('codex', rawAll<OpenAiRow>(db, sql`
          SELECT user_id, model, SUM(uncached_input_tokens) AS inp, SUM(cached_input_tokens) AS cached, SUM(output_tokens) AS outp,
                 ${segOf('codex_turns', 'started_at')} AS seg
          FROM codex_turns
          WHERE started_at >= ${start} AND started_at < ${end}${forUsers('user_id')}
          GROUP BY user_id, model, seg`))
      : Promise.resolve([] as OpenAiRow[]),
  ]);
  const missing = (['code', 'cowork', 'chatgpt', 'codex'] as const).filter(p => failures.has(p));
  // Nothing at all could be read: an error, not a month of nothing.
  if (missing.length === (hasOpenAi ? 4 : 2)) throw failures.get('code');
  const lost = (p: SpendReviewSurface) => failures.has(p);
  // Cowork takes two reads: with only one of them, it is left out whole.
  const coworkRows = lost('cowork') ? [] : coworkSpendRows;

  // --- Stage 3: attribute the spend to people, always in the same order (Code, Cowork, ChatGPT, Codex) ---
  const users = new Map<string, MutableUser>();
  const unpricedModels = new Set<string>();
  const modelsSeen: string[] = [];
  const codeTokens: CodeTokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  // Cache-savings estimate: cache-read tokens cost (in − cacheRead) less than
  // full input. Accumulate for priced models only; if any priced model lacks a
  // usable cache-read rate we can't estimate honestly → null.
  let cacheSavingsUsd = 0;
  let cacheSavingsUnknown = false;
  // Surface totals — accumulated alongside the per-user loops below.
  let codeSurfaceUsd = 0;
  let coworkSurfaceUsd = 0;
  const coworkSurfaceTokens: CodeTokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };

  function getUser(userId: string | null): MutableUser {
    const key = userId ?? NULL_USER_KEY;
    let u = users.get(key);
    if (!u) {
      u = { userId: key, displayName: key, codeUsd: 0, coworkUsd: 0, chatgptUsd: 0, codexUsd: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 } };
      users.set(key, u);
    }
    return u;
  }
  function segOfUser(u: MutableUser, seg: number | string | null | undefined): SegSpend | null {
    if (!moves.has(u.userId)) return null;
    const n = Number(seg ?? 0);
    if (!u.segs) u.segs = new Map();
    let part = u.segs.get(n);
    if (!part) {
      part = { codeUsd: 0, coworkUsd: 0, chatgptUsd: 0, codexUsd: 0, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 } };
      u.segs.set(n, part);
    }
    return part;
  }

  // --- Code spend per (user_id, model) ---
  for (const row of codeRows) {
    // Token totals are exact and count ALL usage, including rows whose model
    // is unpriced or NULL — tokens are real even when we can't price them.
    const ti = Number(row.i ?? 0), to = Number(row.o ?? 0), tcw = Number(row.cw ?? 0), tcr = Number(row.cr ?? 0);
    codeTokens.input += ti;
    codeTokens.output += to;
    codeTokens.cacheWrite += tcw;
    codeTokens.cacheRead += tcr;
    // Attribute tokens to the user regardless of whether the model prices.
    const tu = getUser(row.user_id);
    tu.tokens.input += ti;
    tu.tokens.output += to;
    tu.tokens.cacheWrite += tcw;
    tu.tokens.cacheRead += tcr;
    const ts = segOfUser(tu, row.seg);
    if (ts) { ts.tokens.input += ti; ts.tokens.output += to; ts.tokens.cacheWrite += tcw; ts.tokens.cacheRead += tcr; }

    if (!row.model) continue;
    modelsSeen.push(row.model);
    const usd = priceTokens(
      row.model,
      {
        inputTokens: ti,
        outputTokens: to,
        cacheCreationTokens: tcw,
        cacheReadTokens: tcr,
      },
      rates
    );
    if (usd === null) {
      unpricedModels.add(row.model);
      tu.unpriced = true;
      continue;
    }
    const u = getUser(row.user_id);
    u.codeUsd += usd;
    const us = segOfUser(u, row.seg);
    if (us) us.codeUsd += usd;
    codeSurfaceUsd += usd;

    // Cache-savings estimate for this priced model.
    const r = rates[row.model] ?? rates[normalizeModelId(row.model)];
    if (r && typeof r.in === 'number' && typeof r.cacheRead === 'number') {
      cacheSavingsUsd += (tcr / 1_000_000) * (r.in - r.cacheRead);
    } else {
      cacheSavingsUnknown = true;
    }
  }

  // --- Cowork spend per user ---
  for (const row of coworkRows) {
    const u = getUser(row.user_id);
    const c = Number(row.c ?? 0);
    u.coworkUsd += c;
    if (Number(row.uncosted ?? 0) > 0) u.unpriced = true;
    const us = segOfUser(u, row.seg);
    if (us) us.coworkUsd += c;
    coworkSurfaceUsd += c;
  }

  // --- Cowork surface tokens (parsed from token_usage JSON, malformed/null skipped) ---
  // token_usage is `jsonb` (codec returns a parsed object) — jsonToText()
  // normalises it back to a JSON string for JSON.parse() below.
  // Cowork token totals: the daily totals already read each call's token_usage as this used to.
  // Cost coverage comes from the same model-call rows.
  const coworkCostCoverage = { total: 0, withCost: 0 };
  for (const row of lost('cowork') ? [] : coworkTokenRows) {
    const cached = Number(row.cr ?? 0);
    coworkSurfaceTokens.input += Number(row.i ?? 0);
    coworkSurfaceTokens.output += Number(row.o ?? 0);
    coworkSurfaceTokens.cacheWrite += Number(row.cw ?? 0);
    coworkSurfaceTokens.cacheRead += cached;
    coworkCostCoverage.total += Number(row.calls ?? 0);
    coworkCostCoverage.withCost += Number(row.costed ?? 0);
    // Cached tokens join the caching estimate at list rates; Cowork's spend stays the cost Claude
    // reported. A model with no price is left out, as Claude Code's is.
    const r = row.model === null ? undefined : rates[row.model] ?? rates[normalizeModelId(row.model)];
    if (!r || cached === 0) continue;
    if (typeof r.in === 'number' && typeof r.cacheRead === 'number') {
      cacheSavingsUsd += (cached / 1_000_000) * (r.in - r.cacheRead);
    } else {
      cacheSavingsUnknown = true;
    }
  }

  // --- ChatGPT and Codex ---
  // A model with no rate is named, never counted as $0. Tokens stay apart
  // from Claude's token totals.
  const openaiUnpriced = new Set<string>();
  let chatgptSurfaceUsd: number | null = null;
  let codexSurfaceUsd = 0;
  const chatgptTokens: CodeTokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const codexTokens: CodeTokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  if (hasOpenAi) {
    if (chatgptSeen) chatgptSurfaceUsd = 0;
    const priceInto = (
      rows: OpenAiRow[],
      tokens: CodeTokens,
      add: (u: MutableUser, usd: number, part: SegSpend | null) => void,
    ) => {
      for (const row of rows) {
        const inp = Number(row.inp ?? 0), cached = Number(row.cached ?? 0), outp = Number(row.outp ?? 0);
        tokens.input += inp;
        tokens.output += outp;
        tokens.cacheRead += cached;
        // Listed even when unpriced, as Claude Code's users are.
        const u = getUser(row.user_id);
        const usage = { inputTokens: inp, outputTokens: outp, cacheReadTokens: cached, cacheCreationTokens: 0 };
        // A ChatGPT record with no token split is valued at OpenAI's own figure (lib/openai/cost-value.ts).
        const usd = row.no_split
          ? valueChatgptCost(row.model, usage, Number(row.reported ?? 0), rates)
          : row.model === null ? null : priceTokens(row.model, usage, rates);
        if (usd === null || (row.no_split && Number(row.unknown_usd ?? 0) > 0)) { openaiUnpriced.add(row.model ?? '(no model)'); u.unpriced = true; }
        if (usd === null) continue;
        add(u, usd, segOfUser(u, row.seg));
        // Cached input is billed at OpenAI's discounted rate: the saving joins the caching estimate.
        // A record valued at OpenAI's own figure can arrive with no model.
        const r = row.model === null ? undefined : rates[row.model] ?? rates[normalizeModelId(row.model)];
        if (r && typeof r.in === 'number' && typeof r.cacheRead === 'number') {
          cacheSavingsUsd += (cached / 1_000_000) * (r.in - r.cacheRead);
        } else if (cached > 0) {
          cacheSavingsUnknown = true;
        }
      }
    };
    priceInto(chatgptRows, chatgptTokens, (u, usd, part) => { u.chatgptUsd += usd; if (part) part.chatgptUsd += usd; chatgptSurfaceUsd = (chatgptSurfaceUsd ?? 0) + usd; });
    priceInto(codexRows, codexTokens, (u, usd, part) => { u.codexUsd += usd; if (part) part.codexUsd += usd; codexSurfaceUsd += usd; });
  }

  // --- Bucket users into cost centres / unallocated ---
  const centreMap = new Map<string, ChargebackCentre>();
  const unallocatedUsers: ChargebackUser[] = [];
  let grandTotalUsd = 0;

  let openaiTotalUsd = 0;
  for (const u of users.values()) {
    const totalUsd = u.codeUsd + u.coworkUsd + u.chatgptUsd + u.codexUsd;
    grandTotalUsd += totalUsd;
    openaiTotalUsd += u.chatgptUsd + u.codexUsd;

    const isNullUser = u.userId === NULL_USER_KEY;
    const userRow = isNullUser ? undefined : deptByUserId.get(u.userId);
    const displayName = isNullUser
      ? UNMATCHED_USER_ID
      : userRow?.displayName || u.userId;

    // The person's spend in each department they were in this month: one
    // part for almost everyone, one per department for someone who moved.
    const userMoves = moves.get(u.userId);
    const parts: Array<{ department: string | null | undefined; amounts: SegSpend }> = userMoves && u.segs
      ? [...u.segs.entries()].sort((a, b) => a[0] - b[0]).map(([seg, amounts]) => ({
          department: seg === 0 ? userMoves[0].from : userMoves[Math.min(seg, userMoves.length) - 1].to,
          amounts,
        }))
      : [{ department: isNullUser ? null : userRow?.department, amounts: u }];

    for (const part of parts) {
      const a = part.amounts;
      const chargebackUser: ChargebackUser = {
        userId: isNullUser ? UNMATCHED_USER_ID : u.userId,
        displayName,
        codeUsd: a.codeUsd,
        coworkUsd: a.coworkUsd,
        ...(hasOpenAi ? { chatgptUsd: a.chatgptUsd, codexUsd: a.codexUsd } : {}),
        totalUsd: a.codeUsd + a.coworkUsd + a.chatgptUsd + a.codexUsd,
        tokens: a.tokens,
        ...(totalUsd === 0 && u.unpriced ? { unpricedOnly: true as const } : {}),
      };

      const department = part.department;
      if (department && department.trim() !== '') {
        const mapped = deptToCentre.get(department);
        const centreName = mapped ? mapped.name : department;
        const centreCode = mapped ? mapped.code : null;
        let centre = centreMap.get(centreName);
        if (!centre) {
          centre = { name: centreName, code: centreCode, totalUsd: 0, codeUsd: 0, coworkUsd: 0, ...(hasOpenAi ? { chatgptUsd: 0, codexUsd: 0 } : {}), users: [] };
          centreMap.set(centreName, centre);
        }
        centre.users.push(chargebackUser);
        centre.codeUsd += chargebackUser.codeUsd;
        centre.coworkUsd += chargebackUser.coworkUsd;
        if (hasOpenAi) {
          centre.chatgptUsd = (centre.chatgptUsd ?? 0) + (chargebackUser.chatgptUsd ?? 0);
          centre.codexUsd = (centre.codexUsd ?? 0) + (chargebackUser.codexUsd ?? 0);
        }
        centre.totalUsd += chargebackUser.totalUsd;
      } else {
        unallocatedUsers.push(chargebackUser);
      }
    }
  }

  const unallocatedTotalUsd = unallocatedUsers.reduce((s, u) => s + u.totalUsd, 0);

  // --- Reconciliation invariant (hard fail) ---
  const centresTotal = Array.from(centreMap.values()).reduce((s, c) => s + c.totalUsd, 0);
  const reconciled = centresTotal + unallocatedTotalUsd;
  if (Math.abs(grandTotalUsd - reconciled) > 0.005) {
    throw new Error(
      `Chargeback reconciliation failed for period ${period}: grandTotalUsd=${grandTotalUsd} but centres+unallocated=${reconciled}`
    );
  }

  // --- Sort for deterministic output ---
  const costCentres = Array.from(centreMap.values()).sort((a, b) => b.totalUsd - a.totalUsd);
  for (const centre of costCentres) {
    centre.users.sort((a, b) => b.totalUsd - a.totalUsd);
  }
  unallocatedUsers.sort((a, b) => b.totalUsd - a.totalUsd);

  // --- Top-spenders leaderboard (single-source: flatten the already-built
  // per-user objects across centres + unallocated; no new query/re-sum). A
  // person who moved department this month has a part in two lists: merged
  // back into one entry here. ---
  const allUsers: ChargebackUser[] = mergeUsersById([
    ...costCentres.flatMap(c => c.users),
    ...unallocatedUsers,
  ]);
  const leaderboard: LeaderboardEntry[] = allUsers
    .filter(u => u.totalUsd > 0 && u.userId !== UNMATCHED_USER_ID)
    .sort((a, b) => b.totalUsd - a.totalUsd)
    .slice(0, 10)
    .map(u => ({
      userId: u.userId,
      displayName: u.displayName,
      totalUsd: u.totalUsd,
      codeUsd: u.codeUsd,
      coworkUsd: u.coworkUsd,
      ...(hasOpenAi ? { chatgptUsd: u.chatgptUsd ?? 0, codexUsd: u.codexUsd ?? 0 } : {}),
    }));

  // --- By-surface summary (Chat/Code/Cowork) ---
  const chatSurface: SurfaceSpend = {
    usd: null,
    tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
    basis: 'dormant',
  };
  const codeSurface: SurfaceSpend = { usd: lost('code') ? null : codeSurfaceUsd, tokens: codeTokens, basis: 'estimate' };
  const coworkSurface: SurfaceSpend = { usd: lost('cowork') ? null : coworkSurfaceUsd, tokens: coworkSurfaceTokens, basis: 'actual' };
  const openaiTokens = (t: CodeTokens) => (hasOpenAi ? t : { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 });
  const surfaces: SurfaceSummary = {
    chat: chatSurface,
    code: codeSurface,
    cowork: coworkSurface,
    ...(hasOpenAi ? {
      chatgpt: { usd: lost('chatgpt') ? null : chatgptSurfaceUsd, tokens: chatgptTokens, basis: 'openai_rates' as const },
      codex: { usd: lost('codex') ? null : codexSurfaceUsd, tokens: codexTokens, basis: 'openai_rates' as const },
    } : {}),
    total: {
      usd: codeSurfaceUsd + coworkSurfaceUsd + (chatgptSurfaceUsd ?? 0) + codexSurfaceUsd,
      tokens: {
        input: codeTokens.input + coworkSurfaceTokens.input + openaiTokens(chatgptTokens).input + openaiTokens(codexTokens).input,
        output: codeTokens.output + coworkSurfaceTokens.output + openaiTokens(chatgptTokens).output + openaiTokens(codexTokens).output,
        cacheWrite: codeTokens.cacheWrite + coworkSurfaceTokens.cacheWrite,
        cacheRead: codeTokens.cacheRead + coworkSurfaceTokens.cacheRead + openaiTokens(chatgptTokens).cacheRead + openaiTokens(codexTokens).cacheRead,
      },
    },
  };

  return {
    period,
    periodStart: start,
    periodEnd: end,
    monthToDate: isCurrentMonth(period, nowS),
    status: 'open',
    closedAt: null,
    grandTotalUsd,
    estimated: spendIsPartlyEstimated(modelsSeen, rates),
    unpricedModels: Array.from(unpricedModels).sort(),
    coworkCostCoverage,
    codeTokens,
    cacheSavingsUsd: cacheSavingsUnknown || lost('code') || lost('cowork') || lost('chatgpt') || lost('codex') ? null : cacheSavingsUsd,
    costCentres,
    unallocated: { totalUsd: unallocatedTotalUsd, users: unallocatedUsers },
    surfaces,
    leaderboard,
    ...(hasOpenAi ? {
      vendors: { claudeUsd: grandTotalUsd - openaiTotalUsd, openaiUsd: openaiTotalUsd },
      openaiUnpricedModels: Array.from(openaiUnpriced).sort(),
    } : {}),
    ...(missing.length ? { missing } : {}),
  };
}
