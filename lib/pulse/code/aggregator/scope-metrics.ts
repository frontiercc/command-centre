// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Works out one scope's Developer Pulse figures from its sessions, telemetry metrics, skills and Codex actions.
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { priceTokens, type ModelRates } from '@/lib/pulse/code/rates';
import type { TypedClient } from '@/lib/pulse/code/aggregator/shared';

export interface SessionRow {
  session_id: string;
  user_id: string | null;
  repo: string | null;
  user_msg_count: number;
  tool_use_count: number;
  error_count: number;
  commit_count: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  models_json: string | null;
}

export function computeScopeMetrics(sessions: SessionRow[], rates: ModelRates) {
  let inp = 0, outp = 0, cw = 0, cr = 0, tools = 0, msgs = 0, errors = 0, commits = 0;
  let spend = 0;
  let anyPriced = false;
  const repos = new Set<string>();

  for (const s of sessions) {
    inp += s.input_tokens; outp += s.output_tokens;
    cw += s.cache_creation_tokens; cr += s.cache_read_tokens;
    tools += s.tool_use_count; msgs += s.user_msg_count; errors += s.error_count;
    commits += s.commit_count;
    if (s.repo) repos.add(s.repo);

    if (s.models_json) {
      try {
        const models = JSON.parse(s.models_json) as Record<string, { input: number; output: number; cache_creation: number; cache_read: number }>;
        for (const [model, u] of Object.entries(models)) {
          const usd = priceTokens(model, {
            inputTokens: u.input, outputTokens: u.output,
            cacheCreationTokens: u.cache_creation, cacheReadTokens: u.cache_read,
          }, rates);
          if (usd !== null) { spend += usd; anyPriced = true; }
        }
      } catch { /* malformed rollup JSON — skip pricing for this session */ }
    }
  }

  const totalTokens = inp + outp + cw + cr;
  return {
    spendUsd: anyPriced ? spend : (totalTokens > 0 ? null : 0),
    inputTokens: inp,
    outputTokens: outp,
    cacheHitRatio: (cr + inp) > 0 ? cr / (cr + inp) : null,
    autonomyRatio: msgs > 0 ? tools / msgs : null,
    sessionCount: sessions.length,
    repoCount: repos.size,
    commitCount: commits,
    frictionIndex: tools > 0 ? errors / tools : null,
  };
}

/** Aggregate columns sourced from the OTel metrics stream (code_otel_metrics). */
export interface OtelMetricAgg {
  activeTimeUserS: number;
  activeTimeCliS: number;
  linesAdded: number;
  linesRemoved: number;
  prCount: number;
  editAccept: number;
  editReject: number;
}

export const EMPTY_OTEL_AGG: OtelMetricAgg = {
  activeTimeUserS: 0, activeTimeCliS: 0, linesAdded: 0, linesRemoved: 0,
  prCount: 0, editAccept: 0, editReject: 0,
};

const OTEL = schema.codeOtelMetrics;
const OTEL_SUMS = {
  atu: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.active_time.total' AND ${OTEL.type}='user' THEN ${OTEL.value} END),0)`,
  atc: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.active_time.total' AND ${OTEL.type}='cli' THEN ${OTEL.value} END),0)`,
  la: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.lines_of_code.count' AND ${OTEL.type}='added' THEN ${OTEL.value} END),0)`,
  lr: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.lines_of_code.count' AND ${OTEL.type}='removed' THEN ${OTEL.value} END),0)`,
  prc: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.pull_request.count' THEN ${OTEL.value} END),0)`,
  ea: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.code_edit_tool.decision' AND ${OTEL.type}='accept' THEN ${OTEL.value} END),0)`,
  er: sql<number | string>`COALESCE(SUM(CASE WHEN ${OTEL.metric_name}='claude_code.code_edit_tool.decision' AND ${OTEL.type}='reject' THEN ${OTEL.value} END),0)`,
};

function otelAgg(row: Record<keyof typeof OTEL_SUMS, number | string> | undefined): OtelMetricAgg {
  return {
    activeTimeUserS: Math.round(Number(row?.atu ?? 0)),
    activeTimeCliS: Math.round(Number(row?.atc ?? 0)),
    linesAdded: Math.round(Number(row?.la ?? 0)),
    linesRemoved: Math.round(Number(row?.lr ?? 0)),
    prCount: Math.round(Number(row?.prc ?? 0)),
    editAccept: Math.round(Number(row?.ea ?? 0)),
    editReject: Math.round(Number(row?.er ?? 0)),
  };
}

/**
 * Sum the Phase 1 OTel productivity metrics for a set of users over the window.
 *
 * SUM is only correct when the client exports DELTA temporality (each data point
 * is that interval's increment) — which managed settings are supposed to enforce
 * via OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=delta. It is NOT safe to
 * assume: OTLP's own default is CUMULATIVE, and a fleet exporting cumulative
 * running totals will SUM to a wildly inflated figure (~2,000x, measured on the
 * production instance, every metric affected, not just one). The receiver
 * currently discards the aggregationTemporality flag OTLP supplies, so this
 * function cannot tell the two apart. Verify the fleet's temporality before
 * trusting these numbers.
 */
export async function otelMetricsForUsers(userIds: string[], windowStart: number, windowEnd?: number): Promise<OtelMetricAgg> {
  if (userIds.length === 0) return { ...EMPTY_OTEL_AGG };
  const client = await getTypedClient();
  const t = schema.codeOtelMetrics;
  const rows = await client
    .select(OTEL_SUMS)
    .from(t)
    .where(and(inArray(t.user_id, userIds), gte(t.occurred_at, windowStart), windowEnd !== undefined ? lt(t.occurred_at, windowEnd) : undefined));
  return otelAgg(rows[0]);
}

/** otelMetricsForUsers for each person on their own, in one query. Someone with none is not in it. */
export async function otelMetricsByPerson(windowStart: number, windowEnd?: number): Promise<Map<string, OtelMetricAgg>> {
  const client = await getTypedClient();
  const rows = await client
    .select({ user_id: OTEL.user_id, ...OTEL_SUMS })
    .from(OTEL)
    .where(and(gte(OTEL.occurred_at, windowStart), windowEnd !== undefined ? lt(OTEL.occurred_at, windowEnd) : undefined))
    .groupBy(OTEL.user_id);
  return new Map(rows.filter(r => r.user_id !== null).map(r => [r.user_id as string, otelAgg(r)]));
}

/** skillLeverageForUsers for each person on their own, in one query. Someone with no uses is not in it. */
export async function skillLeverageByPerson(client: TypedClient, windowStart: number, windowEnd?: number): Promise<Map<string, number>> {
  const csi = schema.coworkSkillInvocations;
  const css = schema.codeSessionStats;
  const rows = await client
    .select({
      user_id: csi.user_id,
      chained: sql<number | string>`SUM(CASE WHEN ${csi.invocation_type} = 'agent_chained' THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(csi)
    .innerJoin(css, eq(css.session_id, csi.session_id))
    .where(and(gte(csi.occurred_at, windowStart), windowEnd !== undefined ? lt(csi.occurred_at, windowEnd) : undefined))
    .groupBy(csi.user_id);
  return new Map(rows.map(r => [r.user_id, Number(r.chained) / Number(r.total)]));
}

export async function skillLeverageForUsers(client: TypedClient, userIds: string[], windowStart: number, windowEnd?: number): Promise<number | null> {
  if (userIds.length === 0) return null;
  const csi = schema.coworkSkillInvocations;
  const css = schema.codeSessionStats;
  // Code-surface skill invocations only: restrict to sessions present in code_session_stats.
  const rows = await client
    .select({
      chained: sql<number | string>`SUM(CASE WHEN ${csi.invocation_type} = 'agent_chained' THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(csi)
    .innerJoin(css, eq(css.session_id, csi.session_id))
    .where(and(inArray(csi.user_id, userIds), gte(csi.occurred_at, windowStart), windowEnd !== undefined ? lt(csi.occurred_at, windowEnd) : undefined));
  const row = rows[0];
  const total = Number(row?.total ?? 0);
  if (!total) return null;
  return Number(row?.chained ?? 0) / total;
}

export const isCodexSession = (s: { session_id: string }) => s.session_id.startsWith('codex:');

/**
 * Codex actions, failures and commits per session, from codex_actions, so a
 * Codex session's row in the per-product figures counts them the way a Claude
 * Code session counts its tool calls and commits.
 */
/** Actions, failed actions and commits per Codex session, from codex_actions. */
export async function codexActionCounts(client: TypedClient, sessionIds: string[]): Promise<Map<string, { tools: number; errors: number; commits: number }>> {
  const out = new Map<string, { tools: number; errors: number; commits: number }>();
  const ca = schema.codexActions;
  for (let i = 0; i < sessionIds.length; i += 500) {
    const rows = await client
      .select({
        session_id: ca.session_id,
        tools: sql<number | string>`COUNT(*)`,
        errors: sql<number | string>`COALESCE(SUM(${ca.failed}), 0)`,
        commits: sql<number | string>`COALESCE(SUM(${ca.commit_count}), 0)`,
      })
      .from(ca)
      .where(inArray(ca.session_id, sessionIds.slice(i, i + 500)))
      .groupBy(ca.session_id);
    for (const r of rows) out.set(r.session_id, { tools: Number(r.tools), errors: Number(r.errors), commits: Number(r.commits) });
  }
  return out;
}
