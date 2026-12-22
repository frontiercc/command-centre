// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saves Work Pulse figures: all products to pulse_metrics, one vendor to pulse_metrics_vendor.
import { sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import type { SplitVendor } from '@/lib/pulse/vendor-filter';

export type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/**
 * Write (upsert) a pulse_metrics snapshot for the given scope and period.
 * There is no unique constraint on pulse_metrics for 'rolling' rows, so we
 * just insert a new row each aggregation run — each row is a time-stamped
 * snapshot. 'week' rows ARE upserted, keyed on (scope_type, scope_id,
 * period_start).
 *
 * Weekly upsert ON CONFLICT target: the `idx_pulse_metrics_week` unique index
 * is PARTIAL — `WHERE granularity = 'week'` (Postgres baseline,
 * migrations-pg/0000_...). Postgres requires an ON CONFLICT arbiter to name
 * the partial predicate to infer a partial index, hence
 * `targetWhere: sql\`granularity = 'week'\``.
 *
 * Because the index is partial, a 'rolling' row can NEVER match it — so the
 * rolling INSERT below is a plain insert (a fresh snapshot every run, no
 * conflict possible).
 */
export async function writeMetric(client: TypedClient, params: {
  scopeType: 'user' | 'team' | 'function';
  scopeId: string;
  periodStart: number;
  periodEnd: number;
  oti: number | null;
  dds: number | null;
  psr: number | null;
  ors: number | null;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  eventCount: number;
  orsBreadth?: number | null;
  orsOverlap?: number | null;
  orsPropagation?: number | null;
  granularity?: 'rolling' | 'week';
  // OTI v2: formula generation + early-read/active-day provenance.
  metricVersion?: number;
  otiEarlyRead?: boolean;
  otiActiveDays?: number | null;
  /** Set for one vendor's figures, saved to pulse_metrics_vendor; absent for all products. */
  vendor?: SplitVendor;
}): Promise<void> {
  if (params.vendor) return writeVendorMetric(client, params.vendor, params);
  const t = schema.pulseMetrics;
  const now = Math.floor(Date.now() / 1000);
  const granularity = params.granularity ?? 'rolling';
  const orsBreadth = params.orsBreadth ?? null;
  const orsOverlap = params.orsOverlap ?? null;
  const orsPropagation = params.orsPropagation ?? null;

  const values = {
    scope_type: params.scopeType,
    scope_id: params.scopeId,
    period_start: params.periodStart,
    period_end: params.periodEnd,
    oti: params.oti,
    dds: params.dds,
    psr: params.psr,
    ors: params.ors,
    event_count: params.eventCount,
    tier_1_count: params.tier1Count,
    tier_2_count: params.tier2Count,
    tier_3_count: params.tier3Count,
    ors_breadth: orsBreadth,
    ors_overlap: orsOverlap,
    ors_propagation: orsPropagation,
    computed_at: now,
    // Every aggregator write is OTI v2; default to 2 so callers need not repeat it.
    metric_version: params.metricVersion ?? 2,
    oti_early_read: params.otiEarlyRead ? 1 : 0,
    oti_active_days: params.otiActiveDays ?? null,
  };

  if (granularity === 'rolling') {
    // The unique index is partial (WHERE granularity='week'), so it never
    // applies to a 'rolling' row: a plain insert always appends a fresh
    // time-stamped snapshot and can never collide.
    await client.insert(t).values({ ...values, granularity: 'rolling' });
    return;
  }

  await client
    .insert(t)
    .values({ ...values, granularity: 'week' })
    .onConflictDoUpdate({
      target: [t.scope_type, t.scope_id, t.period_start],
      // The partial index (WHERE granularity='week') is the arbiter; naming
      // the predicate lets Postgres infer it.
      targetWhere: sql`granularity = 'week'`,
      set: {
        period_end: values.period_end,
        oti: values.oti,
        dds: values.dds,
        psr: values.psr,
        ors: values.ors,
        event_count: values.event_count,
        tier_1_count: values.tier_1_count,
        tier_2_count: values.tier_2_count,
        tier_3_count: values.tier_3_count,
        ors_breadth: values.ors_breadth,
        ors_overlap: values.ors_overlap,
        ors_propagation: values.ors_propagation,
        computed_at: values.computed_at,
        metric_version: values.metric_version,
        oti_early_read: values.oti_early_read,
        oti_active_days: values.oti_active_days,
      },
    });
}

/**
 * One vendor's figures, the same shape and upsert rule as writeMetric, in
 * pulse_metrics_vendor. Kept out of pulse_metrics so every existing reader of
 * that table still sees all products only.
 */
async function writeVendorMetric(
  client: TypedClient,
  vendor: SplitVendor,
  params: Omit<Parameters<typeof writeMetric>[1], 'vendor'>,
): Promise<void> {
  const t = schema.pulseMetricsVendor;
  const now = Math.floor(Date.now() / 1000);
  const granularity = params.granularity ?? 'rolling';
  const values = {
    vendor,
    scope_type: params.scopeType,
    scope_id: params.scopeId,
    period_start: params.periodStart,
    period_end: params.periodEnd,
    oti: params.oti,
    dds: params.dds,
    psr: params.psr,
    ors: params.ors,
    event_count: params.eventCount,
    tier_1_count: params.tier1Count,
    tier_2_count: params.tier2Count,
    tier_3_count: params.tier3Count,
    ors_breadth: params.orsBreadth ?? null,
    ors_overlap: params.orsOverlap ?? null,
    ors_propagation: params.orsPropagation ?? null,
    computed_at: now,
    metric_version: params.metricVersion ?? 2,
    oti_early_read: params.otiEarlyRead ? 1 : 0,
    oti_active_days: params.otiActiveDays ?? null,
  };
  if (granularity === 'rolling') {
    await client.insert(t).values({ ...values, granularity: 'rolling' });
    return;
  }
  const set = {
    period_end: values.period_end,
    oti: values.oti,
    dds: values.dds,
    psr: values.psr,
    ors: values.ors,
    event_count: values.event_count,
    tier_1_count: values.tier_1_count,
    tier_2_count: values.tier_2_count,
    tier_3_count: values.tier_3_count,
    ors_breadth: values.ors_breadth,
    ors_overlap: values.ors_overlap,
    ors_propagation: values.ors_propagation,
    computed_at: values.computed_at,
    metric_version: values.metric_version,
    oti_early_read: values.oti_early_read,
    oti_active_days: values.oti_active_days,
  };
  await client
    .insert(t)
    .values({ ...values, granularity: 'week' })
    .onConflictDoUpdate({
      target: [t.vendor, t.scope_type, t.scope_id, t.period_start],
      targetWhere: sql`granularity = 'week'`,
      set,
    });
}
