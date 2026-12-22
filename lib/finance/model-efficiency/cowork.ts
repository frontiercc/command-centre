// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Builds the report for Claude Cowork and ChatGPT.
import { coworkUsageIn, readCoworkUsage } from '@/lib/pulse/cowork/usage-daily';
import { inArray, sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getCodeModelRates, type ModelRates, type TokenUsage } from '@/lib/pulse/code/rates';
import { monthBounds } from '@/lib/finance/period';
import { rankModelsByPrice } from '@/lib/finance/model-tiering';
import { jsonToText } from '@/lib/db/json';
import { chatgptSessionShares } from '@/lib/finance/spend-review-openai';
import type { ModelSpend, ActivityRow } from '@/lib/finance/model-efficiency/types';
import { computeCacheEfficiency, computeCostByType } from '@/lib/finance/model-efficiency/cost-drivers';
import type { ModelEfficiencyReport } from '@/lib/finance/model-efficiency/report';
import { MIN_SESSIONS, MIN_SPEND, deriveFlag } from '@/lib/finance/model-efficiency/flag';
import {
  UNCLASSIFIED_KEY, MAX_MEASURED_BREAKDOWN, type ActivityAcc, getOrCreateActivity, addBreakdownCount, sumUsage,
  tokenTotal, cachedTotal, NO_USAGE, sumAllUsage, foldUsageByModel, foldSpendByModel,
} from '@/lib/finance/model-efficiency/activity';
import { type SessionKindRow, sessionKindSql, buildSessionTaskTypeMap } from '@/lib/finance/model-efficiency/session-kind';

// ─── Cowork surface ──────────────────────────────────────────────────────────

interface CoworkSpendRow {
  session_id: string;
  model: string | null;
  /** `numeric` on Postgres reads back as a string (Policy B) — Number()'d below. */
  cost_usd: number | string | null;
  /** `jsonb` (pre-parsed by the driver) — normalise via jsonToText. */
  token_usage: unknown;
}


/**
 * Parse a `cowork_messages.token_usage` value into a `TokenUsage`.
 *
 * The OTel receiver (`lib/otel/cowork-receiver.ts`, the `claude_code.api_request`
 * case) persists `JSON.stringify({ inputTokens, outputTokens, cacheReadTokens,
 * cacheCreationTokens })` — already camelCase, a 1:1 match for `TokenUsage`
 * (unlike Code's snake_case `code_assistant_meta` columns).
 *
 * `raw` must already be normalised to `string | null` via `jsonToText`.
 * Returns `null` (never zeros) when the value is absent, malformed,
 * or not a JSON object, so a caller can distinguish "no token data" from
 * "genuinely zero tokens" — this is what makes a flag's `estCeilingUsd`
 * fall back to `null` (concentration-only) rather than a fabricated figure.
 */
export function parseCoworkTokenUsage(raw: string | null): TokenUsage | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const p = parsed as Record<string, unknown>;
  return {
    inputTokens: Number(p.inputTokens) || 0,
    outputTokens: Number(p.outputTokens) || 0,
    cacheCreationTokens: Number(p.cacheCreationTokens) || 0,
    cacheReadTokens: Number(p.cacheReadTokens) || 0,
  };
}

export async function buildCoworkModelEfficiency(period: string, surface: 'cowork' | 'chatgpt' = 'cowork'): Promise<ModelEfficiencyReport> {
  const client = await getTypedClient();
  const { start, end } = monthBounds(period);

  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;

  // Each session's kind of work (sessionKindSql, the rule buildSessionTaskTypeMap
  // applies), plus every skill and connector invocation in the month's sessions
  // for the measured drill-down below.
  let rates: ModelRates;
  let rows: CoworkSpendRow[];
  let sessionTaskType: Map<string, string>;
  let skillRows: Array<{ session_id: string; skill_name: string }>;
  let connectorRows: Array<{ session_id: string; mcp_server: string }>;
  const chatgptUnpriced = new Set<string>();

  if (surface === 'chatgpt') {
    // ChatGPT: each conversation's share of its hours' costs, as Spend Review
    // splits them (lib/finance/spend-review-openai.ts). One row per share, in
    // the shape of a Cowork model call; a share on a model with no rate has no
    // cost and its model is listed as unpriced. The shares need the rates, and
    // the lookups below need the shares' sessions, so these run in turn.
    rates = await getCodeModelRates();
    const shared = await chatgptSessionShares(client, rates, start, end, { all: true });
    for (const m of shared.unpricedModels) chatgptUnpriced.add(m);
    rows = [];
    for (const [sid, e] of shared.bySession) {
      for (const p of e.parts) rows.push({ session_id: sid, model: p.model, cost_usd: p.usd, token_usage: p.usage });
    }
    const sessionIds = Array.from(new Set(rows.map((r) => r.session_id)));
    [sessionTaskType, skillRows, connectorRows] = await Promise.all([
      buildSessionTaskTypeMap(client, sessionIds),
      sessionIds.length
        ? client.select({ session_id: csi.session_id, skill_name: csi.skill_name }).from(csi).where(inArray(csi.session_id, sessionIds))
        : Promise.resolve([]),
      sessionIds.length
        ? client.select({ session_id: cmi.session_id, mcp_server: cmi.mcp_server }).from(cmi).where(inArray(cmi.session_id, sessionIds))
        : Promise.resolve([]),
    ]);
  } else {
    // Cowork: the month's model calls, from the Cowork daily totals (lib/pulse/cowork/usage-daily.ts)
    // by session and model. Claude in Office is left out: it has no cost and is estimated
    // separately. The lookups name the same sessions with a subquery, so all five reads run together.
    const usage = () => sql`(${coworkUsageIn(start, end)}) u`;
    const spendSessions = () => sql`SELECT DISTINCT session_id FROM ${usage()} WHERE product = ''`;
    const exec = client as unknown as { execute: (q: SQL) => Promise<{ rows: unknown[] }> };
    const [r, spendRows, kindRows, skills, connectors] = await Promise.all([
      getCodeModelRates(),
      readCoworkUsage<{ session_id: string; model: string | null; costed: string; cost: string | null; with_usage: string; i: string; o: string; cw: string; cr: string }>(sql`
        SELECT session_id, NULLIF(model, '') AS model, SUM(costed) AS costed, SUM(cost_usd) AS cost, SUM(with_usage) AS with_usage,
               SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr
          FROM ${usage()} WHERE product = '' GROUP BY session_id, NULLIF(model, '')`)
        // One row per session and model, in the shape the calls one by one had: a cost when any call
        // carried one, and the token totals when any call carried token figures.
        .then((rows) => rows.map((x): CoworkSpendRow => ({
          session_id: x.session_id,
          model: x.model,
          cost_usd: Number(x.costed) > 0 ? x.cost : null,
          token_usage: Number(x.with_usage) > 0
            ? { inputTokens: Number(x.i) || 0, outputTokens: Number(x.o) || 0, cacheCreationTokens: Number(x.cw) || 0, cacheReadTokens: Number(x.cr) || 0 }
            : null,
        }))),
      exec.execute(sessionKindSql(spendSessions())).then((res) => res.rows as SessionKindRow[]),
      client.select({ session_id: csi.session_id, skill_name: csi.skill_name }).from(csi).where(sql`${csi.session_id} IN (${spendSessions()})`),
      client.select({ session_id: cmi.session_id, mcp_server: cmi.mcp_server }).from(cmi).where(sql`${cmi.session_id} IN (${spendSessions()})`),
    ]);
    rates = r;
    rows = spendRows;
    sessionTaskType = new Map(kindRows.map((k) => [k.session_id, k.task_type]));
    skillRows = skills;
    connectorRows = connectors;
  }

  const activities = new Map<string, ActivityAcc>();

  for (const row of rows) {
    const key = sessionTaskType.get(row.session_id) ?? UNCLASSIFIED_KEY;
    const activity = getOrCreateActivity(activities, key);
    activity.sessionIds.add(row.session_id);

    // Measured spend: the stored cost_usd IS the real dollar figure — summed
    // unconditionally, regardless of whether tokens parsed or the model is
    // priced. Never re-derived via priceTokens (that would be parallel cost
    // math over an already-measured number).
    const cost = row.cost_usd !== null && row.cost_usd !== undefined ? Number(row.cost_usd) : null;
    const hasCost = cost !== null && !Number.isNaN(cost);
    if (hasCost) activity.totalSpendUsd += cost as number;

    if (!row.model) continue; // no model to attribute this row's split to

    if (hasCost) {
      activity.spendByModel.set(row.model, (activity.spendByModel.get(row.model) ?? 0) + (cost as number));
    }

    // Ceiling tokens ONLY — ignored for spend. A null/malformed parse simply
    // means this row contributes no tokens to its model's usage total; its
    // cost_usd has already been counted above.
    const usage = parseCoworkTokenUsage(jsonToText(row.token_usage));
    if (usage) {
      const rowTokens = tokenTotal(usage);
      activity.tokens += rowTokens;
      activity.tokensByModel.set(row.model, (activity.tokensByModel.get(row.model) ?? 0) + rowTokens);
      const existingUsage = activity.usageByModel.get(row.model);
      activity.usageByModel.set(row.model, existingUsage ? sumUsage(existingUsage, usage) : usage);
    }
  }

  // Measured drill-down: skill (cowork_skill_invocations) + connector
  // (cowork_mcp_invocations) invocations, attributed to every activity whose
  // session set includes the invocation's session_id. Neither table carries a
  // per-invocation dollar cost (Cowork prices at the api_request level, not
  // per tool call), so these populate `MeasuredBreakdownItem.count` (an
  // INVOCATION COUNT) via `addBreakdownCount` — `spendUsd` stays 0, never a
  // count masquerading as dollars.
  const sessionToActivityKeys = new Map<string, string[]>();
  for (const activity of activities.values()) {
    for (const sid of activity.sessionIds) {
      const arr = sessionToActivityKeys.get(sid);
      if (arr) arr.push(activity.key);
      else sessionToActivityKeys.set(sid, [activity.key]);
    }
  }
  for (const r of skillRows) {
    for (const activityKey of sessionToActivityKeys.get(r.session_id) ?? []) {
      addBreakdownCount(activities.get(activityKey)!, 'skill', r.skill_name, 1);
    }
  }
  for (const r of connectorRows) {
    for (const activityKey of sessionToActivityKeys.get(r.session_id) ?? []) {
      addBreakdownCount(activities.get(activityKey)!, 'connector', r.mcp_server, 1);
    }
  }

  const activityRows: ActivityRow[] = [];
  const belowVolume: { key: string; label: string; totalSpendUsd: number }[] = [];
  const unpricedModels = new Set<string>(chatgptUnpriced);
  let totalSpendUsd = 0;
  let totalTokens = 0;

  for (const activity of activities.values()) {
    totalSpendUsd += activity.totalSpendUsd;
    totalTokens += activity.tokens;

    const modelsInUse = Array.from(activity.spendByModel.keys());
    const ranked = rankModelsByPrice(modelsInUse, rates);
    // Any model with real measured spend that rankModelsByPrice dropped has
    // no rate entry — surfaced in unpricedModels (never silently $0, and
    // unlike Code, its ALREADY-measured spend still counts toward totals;
    // it just can't participate in tiering/the ceiling estimate).
    for (const m of modelsInUse) {
      if (!ranked.includes(m)) unpricedModels.add(m);
    }

    const byModel: ModelSpend[] = ranked.map((model, idx) => ({
      model,
      tier: idx + 1,
      spendUsd: activity.spendByModel.get(model) ?? 0,
      tokens: activity.tokensByModel.get(model) ?? 0,
      cachedTokens: cachedTotal(activity.usageByModel.get(model) ?? NO_USAGE),
    }));

    // Cowork's drill-down entries carry `count`, not `spendUsd` (always 0
    // here) — rank by count instead.
    const measuredBreakdown = Array.from(activity.breakdown.values())
      .sort((a, b) => (b.count ?? 0) - (a.count ?? 0))
      .slice(0, MAX_MEASURED_BREAKDOWN);

    const sessionCount = activity.sessionIds.size;
    // Cowork never measures friction (no tool-error signal at this level) —
    // deriveFlag is called with checkFriction:false, which both skips the
    // high_friction suppression branch entirely and sets shareBasedOnly:true.
    const flag = deriveFlag(
      { totalSpendUsd: activity.totalSpendUsd },
      { friction: null, sessionCount },
      modelsInUse,
      activity.usageByModel,
      rates,
      { checkFriction: false },
      activity.spendByModel,
    );

    if (!flag && (sessionCount < MIN_SESSIONS || activity.totalSpendUsd < MIN_SPEND)) {
      belowVolume.push({ key: activity.key, label: activity.label, totalSpendUsd: activity.totalSpendUsd });
    }

    activityRows.push({
      key: activity.key,
      label: activity.label,
      judged: true,
      totalSpendUsd: activity.totalSpendUsd,
      tokens: activity.tokens,
      byModel,
      measuredBreakdown,
      friction: null,
      flag,
    });
  }

  activityRows.sort((a, b) => b.totalSpendUsd - a.totalSpendUsd);

  const allModelsInUse = new Set<string>();
  for (const activity of activities.values()) {
    for (const m of activity.spendByModel.keys()) allModelsInUse.add(m);
  }
  const modelOrder = rankModelsByPrice(Array.from(allModelsInUse), rates);
  const cacheEfficiency = computeCacheEfficiency(sumAllUsage(activities));
  const spendByModel = foldSpendByModel(activityRows);
  const costByType = computeCostByType(spendByModel, foldUsageByModel(activities), rates);

  return {
    surface,
    enabled: true,
    hasData: rows.length > 0,
    period: { start, end },
    totals: { spendUsd: totalSpendUsd, tokens: totalTokens },
    activities: activityRows,
    unpricedModels: Array.from(unpricedModels).sort(),
    belowVolume,
    modelOrder,
    cacheEfficiency,
    spendByModel,
    costByType,
  };
}
