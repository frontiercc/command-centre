// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saves Developer Pulse figures: code_metrics, and code_metrics_vendor for one product view.
import { sql } from 'drizzle-orm';
import { compare, saveInBatches } from '@/lib/db/save-in-batches';
import { schema } from '@/lib/db/schema';
import type { computeScopeMetrics, OtelMetricAgg } from '@/lib/pulse/code/aggregator/scope-metrics';
import type { CodeMetricGranularity, CodeVendor, TypedClient } from '@/lib/pulse/code/aggregator/shared';

export interface CodeMetric {
  scopeType: string;
  scopeId: string;
  periodStart: number;
  periodEnd: number;
  metrics: ReturnType<typeof computeScopeMetrics>;
  skillLeverage: number | null;
  otel: OtelMetricAgg;
  granularity: CodeMetricGranularity;
  /** Defaults to the moment it is saved. */
  computedAt?: number;
  /** Set for one product view, saved to code_metrics_vendor. */
  vendor?: CodeVendor;
}

function metricRow({ metrics: m, otel, ...p }: CodeMetric) {
  return {
    scope_type: p.scopeType,
    scope_id: p.scopeId,
    period_start: p.periodStart,
    granularity: p.granularity,
    period_end: p.periodEnd,
    // `numeric`: Drizzle requires a STRING on write to avoid float precision loss.
    spend_usd: m.spendUsd !== null ? String(m.spendUsd) : null,
    input_tokens: m.inputTokens,
    output_tokens: m.outputTokens,
    cache_hit_ratio: m.cacheHitRatio,
    autonomy_ratio: m.autonomyRatio,
    session_count: m.sessionCount,
    repo_count: m.repoCount,
    commit_count: m.commitCount,
    skill_leverage: p.skillLeverage,
    friction_index: m.frictionIndex,
    active_time_user_s: otel.activeTimeUserS,
    active_time_cli_s: otel.activeTimeCliS,
    lines_added: otel.linesAdded,
    lines_removed: otel.linesRemoved,
    pr_count: otel.prCount,
    edit_accept_count: otel.editAccept,
    edit_reject_count: otel.editReject,
    computed_at: p.computedAt ?? Math.floor(Date.now() / 1000),
  };
}

/** What a repeat of the same week replaces: everything but its key. */
const REPLACED = Object.fromEntries(
  ['period_end', 'spend_usd', 'input_tokens', 'output_tokens', 'cache_hit_ratio', 'autonomy_ratio', 'session_count',
    'repo_count', 'commit_count', 'skill_leverage', 'friction_index', 'active_time_user_s', 'active_time_cli_s',
    'lines_added', 'lines_removed', 'pr_count', 'edit_accept_count', 'edit_reject_count', 'computed_at']
    .map(c => [c, sql.raw(`excluded.${c}`)]),
);

/**
 * Saves figures of one kind (the same granularity and view), a batch at a time. The unique index is partial (WHERE granularity='week'), so a
 * rolling row is a fresh time-stamped snapshot that can never collide, and a
 * week's row replaces the one there. Naming the predicate via targetWhere lets
 * Postgres infer the partial index as the arbiter.
 */
export async function writeCodeMetrics(client: TypedClient, metrics: CodeMetric[], allOrNothing = false): Promise<void> {
  if (metrics.length === 0) return;
  const { vendor, granularity } = metrics[0];
  const onWeek = { targetWhere: sql`granularity = 'week'`, set: REPLACED };
  // One fixed order, so two runs that overlap wait for each other and never deadlock.
  const ordered = granularity !== 'week' ? metrics
    : [...metrics].sort((a, b) => a.periodStart - b.periodStart || compare(a.scopeType, b.scopeType) || compare(a.scopeId, b.scopeId));
  await saveInBatches(ordered, async (batch) => {
    if (vendor) {
      const t = schema.codeMetricsVendor;
      const insert = client.insert(t).values(batch.map(m => ({ vendor, ...metricRow(m) })));
      await (granularity === 'week' ? insert.onConflictDoUpdate({ target: [t.vendor, t.scope_type, t.scope_id, t.period_start], ...onWeek }) : insert);
      return;
    }
    const t = schema.codeMetrics;
    const insert = client.insert(t).values(batch.map(metricRow));
    await (granularity === 'week' ? insert.onConflictDoUpdate({ target: [t.scope_type, t.scope_id, t.period_start], ...onWeek }) : insert);
  }, allOrNothing);
}
