// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saves Developer Pulse figures: code_metrics, and code_metrics_vendor for one product view.
import { sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import type { computeScopeMetrics, OtelMetricAgg } from '@/lib/pulse/code/aggregator/scope-metrics';
import type { CodeMetricGranularity, CodeVendor, TypedClient } from '@/lib/pulse/code/aggregator/shared';

export async function writeCodeMetric(
  client: TypedClient, scopeType: string, scopeId: string, periodStart: number, periodEnd: number,
  m: ReturnType<typeof computeScopeMetrics>, skillLeverage: number | null, otel: OtelMetricAgg,
  granularity: CodeMetricGranularity = 'rolling',
  vendor?: CodeVendor,
): Promise<void> {
  if (vendor) return writeVendorMetric(client, vendor, scopeType, scopeId, periodStart, periodEnd, m, skillLeverage, otel, granularity);
  const t = schema.codeMetrics;
  const computedAt = Math.floor(Date.now() / 1000);

  // spend_usd is `numeric` (Drizzle requires a STRING on write to avoid float
  // precision loss) — String()-encode once here, mirroring lib/pulse/cowork/
  // session-aggregator.ts's total_cost_usd write.
  const values = {
    scope_type: scopeType,
    scope_id: scopeId,
    period_start: periodStart,
    period_end: periodEnd,
    spend_usd: m.spendUsd !== null ? String(m.spendUsd) : null,
    input_tokens: m.inputTokens,
    output_tokens: m.outputTokens,
    cache_hit_ratio: m.cacheHitRatio,
    autonomy_ratio: m.autonomyRatio,
    session_count: m.sessionCount,
    repo_count: m.repoCount,
    commit_count: m.commitCount,
    skill_leverage: skillLeverage,
    friction_index: m.frictionIndex,
    active_time_user_s: otel.activeTimeUserS,
    active_time_cli_s: otel.activeTimeCliS,
    lines_added: otel.linesAdded,
    lines_removed: otel.linesRemoved,
    pr_count: otel.prCount,
    edit_accept_count: otel.editAccept,
    edit_reject_count: otel.editReject,
    computed_at: computedAt,
  };

  if (granularity !== 'week') {
    // The unique index is partial (WHERE granularity='week'), so it never
    // applies to a rolling row: a plain insert always appends a fresh
    // time-stamped snapshot and can never collide.
    await client.insert(t).values({ ...values, granularity });
    return;
  }

  // Weekly rows are upserted — one row per (scope_type, scope_id, period_start)
  // where granularity='week', keyed on the partial unique index. Naming the
  // predicate via targetWhere lets Postgres infer the partial index as the
  // arbiter.
  await client
    .insert(t)
    .values({ ...values, granularity: 'week' })
    .onConflictDoUpdate({
      target: [t.scope_type, t.scope_id, t.period_start],
      targetWhere: sql`granularity = 'week'`,
      set: {
        period_end: values.period_end,
        spend_usd: values.spend_usd,
        input_tokens: values.input_tokens,
        output_tokens: values.output_tokens,
        cache_hit_ratio: values.cache_hit_ratio,
        autonomy_ratio: values.autonomy_ratio,
        session_count: values.session_count,
        repo_count: values.repo_count,
        commit_count: values.commit_count,
        skill_leverage: values.skill_leverage,
        friction_index: values.friction_index,
        active_time_user_s: values.active_time_user_s,
        active_time_cli_s: values.active_time_cli_s,
        lines_added: values.lines_added,
        lines_removed: values.lines_removed,
        pr_count: values.pr_count,
        edit_accept_count: values.edit_accept_count,
        edit_reject_count: values.edit_reject_count,
        computed_at: values.computed_at,
      },
    });
}

/** Same row as writeCodeMetric, into code_metrics_vendor for one product view. */
async function writeVendorMetric(
  client: TypedClient, vendor: CodeVendor, scopeType: string, scopeId: string, periodStart: number, periodEnd: number,
  m: ReturnType<typeof computeScopeMetrics>, skillLeverage: number | null, otel: OtelMetricAgg,
  granularity: CodeMetricGranularity,
): Promise<void> {
  const t = schema.codeMetricsVendor;
  const set = {
    period_end: periodEnd,
    spend_usd: m.spendUsd !== null ? String(m.spendUsd) : null,
    input_tokens: m.inputTokens,
    output_tokens: m.outputTokens,
    cache_hit_ratio: m.cacheHitRatio,
    autonomy_ratio: m.autonomyRatio,
    session_count: m.sessionCount,
    repo_count: m.repoCount,
    commit_count: m.commitCount,
    skill_leverage: skillLeverage,
    friction_index: m.frictionIndex,
    active_time_user_s: otel.activeTimeUserS,
    active_time_cli_s: otel.activeTimeCliS,
    lines_added: otel.linesAdded,
    lines_removed: otel.linesRemoved,
    pr_count: otel.prCount,
    edit_accept_count: otel.editAccept,
    edit_reject_count: otel.editReject,
    computed_at: Math.floor(Date.now() / 1000),
  };
  const values = { vendor, scope_type: scopeType, scope_id: scopeId, period_start: periodStart, ...set, granularity };
  if (granularity !== 'week') {
    await client.insert(t).values(values);
    return;
  }
  await client.insert(t).values(values).onConflictDoUpdate({
    target: [t.vendor, t.scope_type, t.scope_id, t.period_start],
    targetWhere: sql`granularity = 'week'`,
    set,
  });
}
