// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Builds the report for Claude Code and Codex.
import { codeUsageIn, readCodeUsage } from '@/lib/pulse/code/usage-daily';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getCodeWorkTypeLabeller } from '@/lib/pulse/code/tier-config';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getCodeModelRates, priceTokens, type TokenUsage } from '@/lib/pulse/code/rates';
import { monthBounds } from '@/lib/finance/period';
import { rankModelsByPrice } from '@/lib/finance/model-tiering';
import type { ModelSpend, ActivityRow } from '@/lib/finance/model-efficiency/types';
import { computeCacheEfficiency, computeCostByType } from '@/lib/finance/model-efficiency/cost-drivers';
import type { ModelEfficiencyReport } from '@/lib/finance/model-efficiency/report';
import { MIN_SESSIONS, MIN_SPEND, deriveFlag } from '@/lib/finance/model-efficiency/flag';
import {
  UNCLASSIFIED_KEY, MAX_MEASURED_BREAKDOWN, type ActivityAcc, getOrCreateActivity, addBreakdown, sumUsage, tokenTotal,
  cachedTotal, NO_USAGE, sumAllUsage, foldUsageByModel, foldSpendByModel,
} from '@/lib/finance/model-efficiency/activity';

// ─── Code surface ────────────────────────────────────────────────────────────

interface CodeRow {
  session_id: string;
  work_type: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  skill_name: string | null;
  agent_name: string | null;
  effort: string | null;
}

export async function buildCodeModelEfficiency(period: string, surface: 'code' | 'codex' = 'code'): Promise<ModelEfficiencyReport> {
  const client = await getTypedClient();
  const { start, end } = monthBounds(period);

  const csc = schema.codeSessionClassifications;
  const ct = schema.codexTurns;
  const ca = schema.codexActions;

  // Friction per activity needs each session's tool uses and errors.
  // Claude Code's come from code_session_stats (one row per session), joined
  // onto the month's rows so they arrive with them; Codex's from its actions
  // in codex_actions (each action a tool use, a failed one an error), as the
  // Code figures count them (codexActionCounts in lib/pulse/code/aggregator.ts),
  // read for the month's Codex sessions alongside the rows.
  type StatsRow = { session_id: string; tool_use_count: number | string | null; error_count: number | string | null };
  type CodeRowWithStats = CodeRow & { stats_session?: string | null; stats_tool_use_count?: number | string | null; stats_error_count?: number | string | null };

  // --- Stage 1: rates, the month's rows, the work-type labels and (Codex) the session stats, together ---
  const [rates, rows, codeLabel, codexStatsRows] = await Promise.all([
    getCodeModelRates(),
    // Codex: each turn's tokens (OpenAI sends no cache-write tokens, and no
    // skill, subagent or effort per turn).
    surface === 'codex'
      ? client
          .select({
            session_id: ct.session_id,
            work_type: csc.work_type,
            model: ct.model,
            input_tokens: ct.uncached_input_tokens,
            output_tokens: ct.output_tokens,
            cache_creation_tokens: sql<number>`0`,
            cache_read_tokens: ct.cached_input_tokens,
            skill_name: sql<string | null>`NULL`,
            agent_name: sql<string | null>`NULL`,
            effort: sql<string | null>`NULL`,
          })
          .from(ct)
          .leftJoin(csc, eq(csc.session_id, ct.session_id))
          .where(and(gte(ct.started_at, start), lt(ct.started_at, end))) as Promise<CodeRowWithStats[]>
      // Claude Code: the daily totals (lib/pulse/code/usage-daily.ts) by session, model, skill,
      // subagent and effort. Pricing is per token, so pricing the totals equals pricing each call.
      : readCodeUsage<CodeRowWithStats>(sql`
          SELECT u.session_id, csc.work_type, NULLIF(u.model, '') AS model,
                 SUM(u.input_tokens) AS input_tokens, SUM(u.output_tokens) AS output_tokens,
                 SUM(u.cache_creation_tokens) AS cache_creation_tokens, SUM(u.cache_read_tokens) AS cache_read_tokens,
                 NULLIF(u.skill_name, '') AS skill_name, NULLIF(u.agent_name, '') AS agent_name, NULLIF(u.effort, '') AS effort,
                 css.session_id AS stats_session, css.tool_use_count AS stats_tool_use_count, css.error_count AS stats_error_count
            FROM (${codeUsageIn(start, end)}) u
            LEFT JOIN code_session_classifications csc ON csc.session_id = u.session_id
            LEFT JOIN code_session_stats css ON css.session_id = u.session_id
           GROUP BY u.session_id, csc.work_type, NULLIF(u.model, ''), NULLIF(u.skill_name, ''), NULLIF(u.agent_name, ''), NULLIF(u.effort, ''),
                    css.session_id, css.tool_use_count, css.error_count`),
    getCodeWorkTypeLabeller(),
    surface === 'codex'
      ? client
          .select({
            session_id: ca.session_id,
            tool_use_count: sql<number | string>`COUNT(*)`,
            error_count: sql<number | string>`COALESCE(SUM(${ca.failed}), 0)`,
          })
          .from(ca)
          .where(inArray(ca.session_id, client
            .select({ session_id: ct.session_id })
            .from(ct)
            .where(and(gte(ct.started_at, start), lt(ct.started_at, end)))))
          .groupBy(ca.session_id) as Promise<StatsRow[]>
      : Promise.resolve([] as StatsRow[]),
  ]);

  const unpricedModels = new Set<string>();
  const activities = new Map<string, ActivityAcc>();

  for (const row of rows) {
    const key = row.work_type ?? UNCLASSIFIED_KEY;
    const activity = getOrCreateActivity(activities, key);
    if (key !== UNCLASSIFIED_KEY) activity.label = codeLabel(key);
    activity.sessionIds.add(row.session_id);

    if (!row.model) continue;

    const usage: TokenUsage = {
      inputTokens: Number(row.input_tokens) || 0,
      outputTokens: Number(row.output_tokens) || 0,
      cacheCreationTokens: Number(row.cache_creation_tokens) || 0,
      cacheReadTokens: Number(row.cache_read_tokens) || 0,
    };
    const cost = priceTokens(row.model, usage, rates);
    if (cost === null) {
      // Unpriced rows contribute NEITHER spend NOR a model-split entry —
      // never treated as $0. They only mark unpricedModels.
      unpricedModels.add(row.model);
      continue;
    }

    const rowTokens = tokenTotal(usage);
    activity.totalSpendUsd += cost;
    activity.tokens += rowTokens;
    activity.spendByModel.set(row.model, (activity.spendByModel.get(row.model) ?? 0) + cost);
    activity.tokensByModel.set(row.model, (activity.tokensByModel.get(row.model) ?? 0) + rowTokens);
    const existingUsage = activity.usageByModel.get(row.model);
    activity.usageByModel.set(row.model, existingUsage ? sumUsage(existingUsage, usage) : usage);

    if (row.skill_name) addBreakdown(activity, 'skill', row.skill_name, cost);
    if (row.agent_name) addBreakdown(activity, 'subagent', row.agent_name, cost);
    if (row.effort) addBreakdown(activity, 'effort', row.effort, cost);
  }

  // Friction per activity: SUM(error_count) / NULLIF(SUM(tool_use_count), 0)
  // over the activity's sessions; null (not measured) when there are no tool
  // uses. The stats were read with the rows above.
  const statsRows: StatsRow[] = surface === 'codex'
    ? codexStatsRows
    : rows
        .filter((r) => r.stats_session != null)
        .map((r) => ({ session_id: r.stats_session!, tool_use_count: r.stats_tool_use_count ?? null, error_count: r.stats_error_count ?? null }));
  const statsBySession = new Map<string, { tool_use_count: number; error_count: number }>();
  for (const s of statsRows) {
    statsBySession.set(s.session_id, {
      tool_use_count: Number(s.tool_use_count) || 0,
      error_count: Number(s.error_count) || 0,
    });
  }

  const activityRows: ActivityRow[] = [];
  const belowVolume: { key: string; label: string; totalSpendUsd: number }[] = [];
  let totalSpendUsd = 0;
  let totalTokens = 0;

  for (const activity of activities.values()) {
    totalSpendUsd += activity.totalSpendUsd;
    totalTokens += activity.tokens;

    let toolSum = 0;
    let errorSum = 0;
    for (const sid of activity.sessionIds) {
      const s = statsBySession.get(sid);
      if (s) {
        toolSum += s.tool_use_count;
        errorSum += s.error_count;
      }
    }
    const friction = toolSum > 0 ? errorSum / toolSum : null;

    const modelsInUse = Array.from(activity.spendByModel.keys());
    const ranked = rankModelsByPrice(modelsInUse, rates);
    const byModel: ModelSpend[] = ranked.map((model, idx) => ({
      model,
      tier: idx + 1,
      spendUsd: activity.spendByModel.get(model) ?? 0,
      tokens: activity.tokensByModel.get(model) ?? 0,
      cachedTokens: cachedTotal(activity.usageByModel.get(model) ?? NO_USAGE),
    }));

    const measuredBreakdown = Array.from(activity.breakdown.values())
      .sort((a, b) => b.spendUsd - a.spendUsd)
      .slice(0, MAX_MEASURED_BREAKDOWN);

    const sessionCount = activity.sessionIds.size;
    const flag = deriveFlag(
      { totalSpendUsd: activity.totalSpendUsd },
      { friction, sessionCount },
      modelsInUse,
      activity.usageByModel,
      rates,
      { checkFriction: true },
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
      friction,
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
