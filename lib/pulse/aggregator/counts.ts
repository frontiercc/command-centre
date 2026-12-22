// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Counts and averages the Work Pulse aggregation is built from: tiers, new classifications, confirmed capabilities.
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import type { OtiResult } from '@/lib/pulse/metrics/oti';
import { messageVendor } from '@/lib/pulse/vendor-filter';
import type { Vendor } from '@/lib/dashboard/vendor';
import type { TypedClient } from '@/lib/pulse/aggregator/write-metric';

/**
 * Fetch tier counts for a user or group of users over a window.
 */
export async function getTierCountsForUsers(
  client: TypedClient,
  userIds: string[],
  windowStart: number,
  windowEnd: number,
  vendor: Vendor = 'all',
): Promise<{ t1: number; t2: number; t3: number; total: number }> {
  if (userIds.length === 0) return { t1: 0, t2: 0, t3: 0, total: 0 };

  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;

  const rows = await client
    .select({
      t1: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 1 THEN 1 ELSE 0 END)`,
      t2: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 2 THEN 1 ELSE 0 END)`,
      t3: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 3 THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(
      inArray(pc.user_id, userIds),
      eq(pc.classifier_status, 'classified'),
      gte(cm.occurred_at, windowStart),
      lt(cm.occurred_at, windowEnd),
      messageVendor(vendor),
    ));

  const row = rows[0];
  return {
    t1: Number(row?.t1 ?? 0),
    t2: Number(row?.t2 ?? 0),
    t3: Number(row?.t3 ?? 0),
    total: Number(row?.total ?? 0),
  };
}

type TierCounts = { t1: number; t2: number; t3: number; total: number };
export const NO_TIER_COUNTS: TierCounts = { t1: 0, t2: 0, t3: 0, total: 0 };

/**
 * Tier counts for every user over ONE shared window, in a single grouped query.
 *
 * The hourly job used to call getTierCountsForUsers once per person, twice (the
 * rolling week and the calendar week). Each call looked up every message that
 * person has ever had classified, so the work grew with the whole history and
 * with headcount. One grouped query reads only the window's messages, once.
 * Users with nothing in the window are absent from the map (callers use zeros).
 */
export async function getTierCountsByUser(
  client: TypedClient,
  windowStart: number,
  windowEnd: number,
): Promise<Map<string, TierCounts>> {
  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;

  const rows = await client
    .select({
      user_id: pc.user_id,
      t1: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 1 THEN 1 ELSE 0 END)`,
      t2: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 2 THEN 1 ELSE 0 END)`,
      t3: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 3 THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(
      eq(pc.classifier_status, 'classified'),
      gte(cm.occurred_at, windowStart),
      lt(cm.occurred_at, windowEnd),
    ))
    .groupBy(pc.user_id);

  const out = new Map<string, TierCounts>();
  for (const r of rows) {
    out.set(r.user_id, {
      t1: Number(r.t1 ?? 0),
      t2: Number(r.t2 ?? 0),
      t3: Number(r.t3 ?? 0),
      total: Number(r.total ?? 0),
    });
  }
  return out;
}

/**
 * Fetch all classification IDs written since a given ISO timestamp string.
 * Used to scope frontier/capability detection to new rows only.
 */
export async function getClassificationIdsSince(client: TypedClient, since: string | null): Promise<number[]> {
  const pc = schema.pulseClassifications;

  if (!since) {
    // First ever run — process all existing classified rows
    const rows = await client
      .select({ id: pc.id })
      .from(pc)
      .where(eq(pc.classifier_status, 'classified'));
    return rows.map(r => r.id);
  }

  // Convert ISO string to unix timestamp for comparison with classified_at (integer)
  const sinceEpoch = Math.floor(new Date(since).getTime() / 1000);

  const rows = await client
    .select({ id: pc.id })
    .from(pc)
    .where(and(eq(pc.classifier_status, 'classified'), gte(pc.classified_at, sinceEpoch)));
  return rows.map(r => r.id);
}

/**
 * Average the values of a batch metric Map (from computeOtiForUsers /
 * computeDdsForUsers) over a set of member IDs, excluding nulls/missing
 * entries — same semantics as looping computeUserOti/computeUserDds and
 * averaging the non-null results.
 * Returns null if no member has a non-null value.
 */
export function averageOfBatch(batch: Map<string, number | null>, memberIds: string[]): number | null {
  const values: number[] = [];
  for (const id of memberIds) {
    const v = batch.get(id);
    if (v !== null && v !== undefined) values.push(v);
  }
  if (values.length === 0) return null;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Reduce an OTI v2 batch (Map<user, OtiResult|null>) to the numeric value map
 * that averageOfBatch expects: the publishable `value` per user, or null when
 * the user has no value / is stale (< 2 active days).
 */
export function otiValueMap(batch: Map<string, OtiResult | null>): Map<string, number | null> {
  const m = new Map<string, number | null>();
  for (const [id, res] of batch) m.set(id, res && res.value !== null ? res.value : null);
  return m;
}

export async function countConfirmedCapabilities(client: TypedClient, userIds: string[], vendor: Vendor = 'all'): Promise<number> {
  if (userIds.length === 0) return 0;
  const pe = schema.pulseEvents;
  const where = and(inArray(pe.user_id, userIds), eq(pe.event_type, 'capability_creation'), eq(pe.status, 'confirmed'));
  if (vendor === 'all') {
    const rows = await client.select({ cnt: sql<number | string>`COUNT(*)` }).from(pe).where(where);
    return Number(rows[0]?.cnt ?? 0);
  }
  // A capability belongs to the vendor of the prompt it was detected on.
  const rows = await client
    .select({ cnt: sql<number | string>`COUNT(*)` })
    .from(pe)
    .innerJoin(schema.coworkMessages, eq(schema.coworkMessages.id, pe.cowork_message_id))
    .where(and(where, messageVendor(vendor)));
  return Number(rows[0]?.cnt ?? 0);
}
