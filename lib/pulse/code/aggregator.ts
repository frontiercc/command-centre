// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Developer Pulse aggregator — deterministic, no classifier.
 *
 * Two stages, run on the hourly scheduler cycle:
 *   1. rollupCodeSessionStats() — recompute per-session rollups for sessions
 *      with new activity since the last run (high-water mark on ingested_at).
 *   2. runCodeHourlyAggregation() — write code_metrics snapshots per scope
 *      (user / team / function / organisation): 'rolling' over the last 30
 *      days, 'rolling_prior' over the 30 days before that (the comparison),
 *      'rolling_7d' over the last 7 days (the weekly readers), and 'week' per
 *      calendar week.
 *
 * Follows the pattern in lib/db/error-queries.ts / lib/db/queries.ts and
 * mirrors lib/pulse/aggregator/write-metric.ts's writeMetric for the
 * code_metrics rolling/week write semantics: 'rolling', 'rolling_prior' and
 * 'rolling_7d' rows are a plain insert (the partial unique index
 * `idx_code_metrics_week` — WHERE granularity='week' — can never match them,
 * so they always append);
 * 'week' rows are upserted via onConflictDoUpdate with
 * `targetWhere: sql\`granularity = 'week'\`` as the partial index arbiter.
 */
export { runCodeHourlyAggregation } from '@/lib/pulse/code/aggregator/hourly';
export { codexActionCounts, otelMetricsForUsers, type OtelMetricAgg } from '@/lib/pulse/code/aggregator/scope-metrics';
export { deriveRepo, rollupCodeSessionStats } from '@/lib/pulse/code/aggregator/session-rollup';
export { ORG_SCOPE_ID, ROLLING_WINDOW_DAYS, type CodeMetricGranularity, type CodeVendor } from '@/lib/pulse/code/aggregator/shared';
