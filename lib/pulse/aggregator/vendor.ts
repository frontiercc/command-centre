// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Work Pulse figures for one vendor, and the recount of its past weeks.
import { and, eq, gte, isNotNull, lt, sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import { computeOtiForUsers } from '@/lib/pulse/metrics/oti';
import { computeDdsForUsers } from '@/lib/pulse/metrics/dds';
import { computeDeptOrsDetail } from '@/lib/pulse/metrics/ors';
import { weekStart, weekStarts } from '@/lib/pulse/period';
import { messageVendor, type SplitVendor } from '@/lib/pulse/vendor-filter';
import { averageOfBatch, countConfirmedCapabilities, getTierCountsForUsers, otiValueMap } from '@/lib/pulse/aggregator/counts';
import { writeMetric, type TypedClient } from '@/lib/pulse/aggregator/write-metric';

/**
 * The per-user and per-department figures in hourly.ts, for one vendor's prompts
 * only, saved to pulse_metrics_vendor: rolling OTI, DDS, PSR, ORS and tier
 * counts, plus the weekly tier rows. Same windows and rules as the
 * all-products pass; teams are left out (users.team_id is never populated).
 */
export async function aggregateVendor(
  client: TypedClient,
  vendor: SplitVendor,
  now: number,
  startDateMap: Map<string, number>,
  departments: string[],
  gradedSince: number,
): Promise<void> {
  const SEVEN_DAYS = 7 * 24 * 60 * 60;
  const periodStart = now - SEVEN_DAYS;
  const wkStart = weekStart(now);
  const weeklyDds = (t1: number, t2: number, t3: number, total: number): number | null =>
    total > 0 ? (3 * t3 + 2 * t2 + t1) / total : null;

  const pc = schema.pulseClassifications;
  const userIds = (await client
    .selectDistinct({ user_id: pc.user_id })
    .from(pc)
    .innerJoin(schema.coworkMessages, eq(schema.coworkMessages.id, pc.cowork_message_id))
    .where(and(eq(pc.classifier_status, 'classified'), messageVendor(vendor))))
    .map(r => r.user_id);

  const otiByUser = await computeOtiForUsers(userIds, vendor);
  const ddsByUser = await computeDdsForUsers(userIds, vendor);
  for (const user_id of userIds) {
    const otiRes = otiByUser.get(user_id) ?? null;
    const pulseStartAt = startDateMap.get(user_id) ?? null;
    const effectiveStart = pulseStartAt !== null ? Math.max(periodStart, pulseStartAt) : periodStart;
    const counts = await getTierCountsForUsers(client, [user_id], effectiveStart, now + 1, vendor);
    await writeMetric(client, {
      vendor,
      scopeType: 'user',
      scopeId: user_id,
      periodStart: effectiveStart,
      periodEnd: now,
      oti: otiRes && otiRes.value !== null ? otiRes.value : null,
      otiEarlyRead: otiRes?.earlyRead ?? false,
      otiActiveDays: otiRes?.activeDaysCurrent ?? null,
      dds: ddsByUser.get(user_id) ?? null,
      psr: await countConfirmedCapabilities(client, [user_id], vendor),
      ors: null,
      tier1Count: counts.t1,
      tier2Count: counts.t2,
      tier3Count: counts.t3,
      eventCount: counts.total,
    });
    const week = await getTierCountsForUsers(client, [user_id], wkStart, now + 1, vendor);
    await writeMetric(client, {
      vendor,
      scopeType: 'user',
      scopeId: user_id,
      periodStart: wkStart,
      periodEnd: now,
      oti: null,
      dds: weeklyDds(week.t1, week.t2, week.t3, week.total),
      psr: null,
      ors: null,
      tier1Count: week.t1,
      tier2Count: week.t2,
      tier3Count: week.t3,
      eventCount: week.total,
      granularity: 'week',
    });
  }

  for (const department of departments) {
    const memberIds = (await client
      .select({ id: schema.adminUsers.linked_cowork_user_id })
      .from(schema.adminUsers)
      .where(and(eq(schema.adminUsers.department, department), isNotNull(schema.adminUsers.linked_cowork_user_id))))
      .map(r => r.id as string);
    const orsDetail = await computeDeptOrsDetail(department, vendor);
    const counts = await getTierCountsForUsers(client, memberIds, periodStart, now + 1, vendor);
    await writeMetric(client, {
      vendor,
      scopeType: 'function',
      scopeId: department,
      periodStart,
      periodEnd: now,
      oti: averageOfBatch(otiValueMap(await computeOtiForUsers(memberIds, vendor)), memberIds),
      dds: averageOfBatch(await computeDdsForUsers(memberIds, vendor), memberIds),
      psr: await countConfirmedCapabilities(client, memberIds, vendor),
      ors: orsDetail?.ors ?? null,
      tier1Count: counts.t1,
      tier2Count: counts.t2,
      tier3Count: counts.t3,
      eventCount: counts.total,
      orsBreadth: orsDetail?.breadth ?? null,
      orsOverlap: orsDetail?.overlap ?? null,
      orsPropagation: orsDetail?.propagation ?? null,
    });
    const week = await getTierCountsForUsers(client, memberIds, wkStart, now + 1, vendor);
    await writeMetric(client, {
      vendor,
      scopeType: 'function',
      scopeId: department,
      periodStart: wkStart,
      periodEnd: now,
      oti: null,
      dds: weeklyDds(week.t1, week.t2, week.t3, week.total),
      psr: null,
      ors: null,
      tier1Count: week.t1,
      tier2Count: week.t2,
      tier3Count: week.t3,
      eventCount: week.total,
      granularity: 'week',
    });
  }

  await refreshPastVendorWeeks(client, vendor, now, departments, gradedSince);
}

/** Completed weeks the per-vendor weekly rows reach back over (the Delegation View's longest window). */
const PAST_VENDOR_WEEKS = 52;
const WEEK = 7 * 24 * 60 * 60;

/**
 * The per-vendor table only gains a week while the aggregator runs in it, so
 * a vendor view had no history before the first run, and a week written
 * before all its prompts were graded stayed short. This recounts every
 * completed week (within PAST_VENDOR_WEEKS) that has a prompt graded since
 * gradedSince, writing its user and department rows with the same counts as
 * the weekly rows above, bounded to the week by the prompt's own time. Weeks
 * with nothing newly graded are left exactly as they are, so prompts later
 * removed by retention never shrink an old week.
 */
async function refreshPastVendorWeeks(
  client: TypedClient,
  vendor: SplitVendor,
  now: number,
  departments: string[],
  gradedSince: number,
): Promise<void> {
  const current = weekStart(now);
  const from = weekStarts(current - 1, PAST_VENDOR_WEEKS)[0];
  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;
  // Monday 00:00 UTC of the prompt's week, the same rule as weekStart() (1 January 1970 was a Thursday).
  const ws = sql<number | string>`(${cm.occurred_at} - (((${cm.occurred_at} / 86400) + 3) % 7) * 86400 - (${cm.occurred_at} % 86400))`;
  const inWindow = and(
    eq(pc.classifier_status, 'classified'),
    gte(cm.occurred_at, from),
    lt(cm.occurred_at, current),
    messageVendor(vendor),
  );

  const touched = (await client
    .selectDistinct({ week: ws })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(inWindow, gte(pc.classified_at, gradedSince))))
    .map(r => Number(r.week));
  if (touched.length === 0) return;
  const weekSet = new Set(touched);

  const activity = (await client
    .select({
      user_id: pc.user_id,
      week: ws,
      t1: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 1 THEN 1 ELSE 0 END)`,
      t2: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 2 THEN 1 ELSE 0 END)`,
      t3: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 3 THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(inWindow, gte(cm.occurred_at, Math.min(...touched)), lt(cm.occurred_at, Math.max(...touched) + WEEK)))
    .groupBy(pc.user_id, ws))
    .filter(r => weekSet.has(Number(r.week)));

  type Counts = { t1: number; t2: number; t3: number; total: number };
  const write = async (scopeType: 'user' | 'function', scopeId: string, week: number, c: Counts) => {
    await writeMetric(client, {
      vendor,
      scopeType,
      scopeId,
      periodStart: week,
      periodEnd: week + WEEK,
      oti: null,
      dds: c.total > 0 ? (3 * c.t3 + 2 * c.t2 + c.t1) / c.total : null,
      psr: null,
      ors: null,
      tier1Count: c.t1,
      tier2Count: c.t2,
      tier3Count: c.t3,
      eventCount: c.total,
      granularity: 'week',
    });
  };

  const byUserWeek = new Map<string, Map<number, Counts>>();
  for (const r of activity) {
    if (!r.user_id) continue;
    const week = Number(r.week);
    const c = { t1: Number(r.t1), t2: Number(r.t2), t3: Number(r.t3), total: Number(r.total) };
    if (!byUserWeek.has(r.user_id)) byUserWeek.set(r.user_id, new Map());
    byUserWeek.get(r.user_id)!.set(week, c);
    await write('user', r.user_id, week, c);
  }

  // Departments: the same members as the department rows above.
  for (const department of departments) {
    const memberIds = (await client
      .select({ id: schema.adminUsers.linked_cowork_user_id })
      .from(schema.adminUsers)
      .where(and(eq(schema.adminUsers.department, department), isNotNull(schema.adminUsers.linked_cowork_user_id))))
      .map(r => r.id as string);
    const sums = new Map<number, Counts>();
    for (const id of memberIds) {
      for (const [week, c] of byUserWeek.get(id) ?? []) {
        const s0 = sums.get(week) ?? { t1: 0, t2: 0, t3: 0, total: 0 };
        sums.set(week, { t1: s0.t1 + c.t1, t2: s0.t2 + c.t2, t3: s0.t3 + c.t3, total: s0.total + c.total });
      }
    }
    for (const [week, c] of sums) await write('function', department, week, c);
  }
}
