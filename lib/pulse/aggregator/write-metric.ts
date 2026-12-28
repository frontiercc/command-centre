// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saves Work Pulse figures: all products to pulse_metrics, one vendor to pulse_metrics_vendor.
import { sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { compare, saveInBatches } from '@/lib/db/save-in-batches';
import { schema } from '@/lib/db/schema';
import type { SplitVendor } from '@/lib/pulse/vendor-filter';

export type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

export interface PulseMetric {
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
  /** Defaults to the moment it is saved. */
  computedAt?: number;
  /** Set for one vendor's figures, saved to pulse_metrics_vendor; absent for all products. */
  vendor?: SplitVendor;
}

function metricRow(p: PulseMetric) {
  return {
    scope_type: p.scopeType,
    scope_id: p.scopeId,
    period_start: p.periodStart,
    granularity: p.granularity ?? 'rolling',
    period_end: p.periodEnd,
    oti: p.oti,
    dds: p.dds,
    psr: p.psr,
    ors: p.ors,
    event_count: p.eventCount,
    tier_1_count: p.tier1Count,
    tier_2_count: p.tier2Count,
    tier_3_count: p.tier3Count,
    ors_breadth: p.orsBreadth ?? null,
    ors_overlap: p.orsOverlap ?? null,
    ors_propagation: p.orsPropagation ?? null,
    computed_at: p.computedAt ?? Math.floor(Date.now() / 1000),
    // Every aggregator write is OTI v2; default to 2 so callers need not repeat it.
    metric_version: p.metricVersion ?? 2,
    oti_early_read: p.otiEarlyRead ? 1 : 0,
    oti_active_days: p.otiActiveDays ?? null,
  };
}

/** Week rows are saved in one fixed order, so two runs that overlap wait for each other and never deadlock. */
const inKeyOrder = (a: PulseMetric, b: PulseMetric) =>
  a.periodStart - b.periodStart || compare(a.scopeType, b.scopeType) || compare(a.scopeId, b.scopeId);

/** What a repeat of the same week replaces: everything but its key. */
const REPLACED = Object.fromEntries(
  ['period_end', 'oti', 'dds', 'psr', 'ors', 'event_count', 'tier_1_count', 'tier_2_count', 'tier_3_count',
    'ors_breadth', 'ors_overlap', 'ors_propagation', 'computed_at', 'metric_version', 'oti_early_read', 'oti_active_days']
    .map(c => [c, sql.raw(`excluded.${c}`)]),
);

/**
 * Saves figures a batch at a time. A 'rolling' row is a fresh time-stamped
 * snapshot every run: the unique index is PARTIAL (`WHERE granularity =
 * 'week'`), so it can never collide. A 'week' row replaces the one already
 * there for its scope and week, keyed on that index; Postgres needs the
 * predicate named to infer a partial index, hence `targetWhere`.
 *
 * One vendor's figures go to pulse_metrics_vendor, kept out of pulse_metrics so
 * every existing reader of that table still sees all products only.
 */
export async function writeMetrics(client: TypedClient, metrics: PulseMetric[], allOrNothing = false): Promise<void> {
  const groups = new Map<string, PulseMetric[]>();
  for (const m of metrics) {
    const key = `${m.vendor ?? ''}|${m.granularity ?? 'rolling'}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }
  const onWeek = { targetWhere: sql`granularity = 'week'`, set: REPLACED };
  for (const group of groups.values()) {
    const vendor = group[0].vendor;
    const week = group[0].granularity === 'week';
    if (week) group.sort(inKeyOrder);
    await saveInBatches(group, async (batch) => {
      if (vendor) {
        const t = schema.pulseMetricsVendor;
        const insert = client.insert(t).values(batch.map(m => ({ vendor, ...metricRow(m) })));
        await (week ? insert.onConflictDoUpdate({ target: [t.vendor, t.scope_type, t.scope_id, t.period_start], ...onWeek }) : insert);
        return;
      }
      const t = schema.pulseMetrics;
      const insert = client.insert(t).values(batch.map(metricRow));
      await (week ? insert.onConflictDoUpdate({ target: [t.scope_type, t.scope_id, t.period_start], ...onWeek }) : insert);
    }, allOrNothing);
  }
}

export const writeMetric = (client: TypedClient, metric: PulseMetric): Promise<void> => writeMetrics(client, [metric]);
