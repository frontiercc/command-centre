// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Work Pulse figures for one vendor, and the recount of past weeks for any view.
import { and, eq, gte, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import { collectAndSave } from '@/lib/db/save-in-batches';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { computeOtiForUsers } from '@/lib/pulse/metrics/oti';
import { computeDdsForUsers } from '@/lib/pulse/metrics/dds';
import { computeDeptOrsDetail } from '@/lib/pulse/metrics/ors';
import { readPastDepartments, type PastDepartments } from '@/lib/pulse/past-departments';
import { weekStart, weekStarts } from '@/lib/pulse/period';
import { messageVendor, type SplitVendor } from '@/lib/pulse/vendor-filter';
import { averageOfBatch, countConfirmedCapabilities, getTierCountsForUsers, otiValueMap } from '@/lib/pulse/aggregator/counts';
import { writeMetrics, type PulseMetric, type TypedClient } from '@/lib/pulse/aggregator/write-metric';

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
): Promise<void> {
  const save = (rows: PulseMetric[]) => writeMetrics(client, rows);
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
  await collectAndSave(save, async (add) => {
    for (const user_id of userIds) {
      const otiRes = otiByUser.get(user_id) ?? null;
      const pulseStartAt = startDateMap.get(user_id) ?? null;
      const effectiveStart = pulseStartAt !== null ? Math.max(periodStart, pulseStartAt) : periodStart;
      const counts = await getTierCountsForUsers(client, [user_id], effectiveStart, now + 1, vendor);
      await add({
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
      await add({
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
  });

  await collectAndSave(save, async (add) => {
    for (const department of departments) {
      const memberIds = (await client
        .select({ id: schema.adminUsers.linked_cowork_user_id })
        .from(schema.adminUsers)
        .where(and(eq(schema.adminUsers.department, department), isNotNull(schema.adminUsers.linked_cowork_user_id))))
        .map(r => r.id as string);
      const orsDetail = await computeDeptOrsDetail(department, vendor);
      const counts = await getTierCountsForUsers(client, memberIds, periodStart, now + 1, vendor);
      await add({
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
      await add({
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
  });
}

/** Completed weeks the weekly rows reach back over (the Delegation View's longest window). */
const PAST_WEEKS = 52;
const WEEK = 7 * 24 * 60 * 60;

type Counts = { t1: number; t2: number; t3: number; total: number };
const NONE: Counts = { t1: 0, t2: 0, t3: 0, total: 0 };
const same = (a: Counts | undefined, b: Counts) => !!a && a.t1 === b.t1 && a.t2 === b.t2 && a.t3 === b.t3 && a.total === b.total;

/**
 * A week's rows are only written while the aggregator runs in it, so a vendor
 * view had no history before the first run, and a week whose last prompts were
 * graded after it ended stayed short. This recounts every completed week
 * (within PAST_WEEKS) that has a prompt graded since gradedSince, and once the
 * week just ended, to settle a move made in it. Every view given recounts the
 * same weeks, so All stays Claude and OpenAI together. `ruleSince`: rows saved
 * before then put past weeks in the department people had when it was saved.
 */
export async function refreshPastWeeks(client: TypedClient, views: Array<SplitVendor | 'all'>, now: number, gradedSince: number, ruleSince = 0): Promise<void> {
  const current = weekStart(now);
  const from = weekStarts(current - 1, PAST_WEEKS)[0];
  const pc = schema.pulseClassifications;
  // Monday 00:00 UTC of the prompt's week, the same rule as weekStart() (1 January 1970 was a Thursday).
  const at = pc.msg_occurred_at;
  const weeks = new Set((await client
    .selectDistinct({ week: sql<number | string>`(${at} - (((${at} / 86400) + 3) % 7) * 86400 - (${at} % 86400))` })
    .from(pc)
    .where(and(eq(pc.classifier_status, 'classified'), gte(pc.classified_at, gradedSince), gte(at, from), lt(at, current))))
    .map(r => Number(r.week)));
  if (gradedSince < current) weeks.add(current - WEEK);
  if (weeks.size === 0) return;
  const past = await readPastDepartments(client, 'accounts');
  for (const week of weeks) for (const view of views) await withTx(client, tx => recountWeek(tx, view, week, past, ruleSince));
}

/**
 * One past week of one view: its user and department rows, with the same counts
 * as the weekly rows above, bounded to the week by the prompt's own time. Runs
 * in a transaction of its own and saves only rows that change, so an
 * interrupted run never leaves people and their department apart.
 *
 * Retention never shrinks a week: a person's row that already holds more
 * prompts than are still stored is kept. A department's row is the rows of
 * whoever was in it when the week ended (lib/pulse/past-departments.ts), so a
 * move leaves the weeks before it alone. One holding work nobody known today
 * accounts for (an account deleted since) keeps it and gains what its people
 * gained, with those put in it since added whole and those moved out taken out.
 */
async function recountWeek(client: TypedClient, view: SplitVendor | 'all', week: number, past: PastDepartments, ruleSince: number): Promise<void> {
  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;
  // What the week holds now, locked in the order rows are saved in. Both tables have these columns.
  const saved = view === 'all' ? schema.pulseMetrics : (schema.pulseMetricsVendor as unknown as typeof schema.pulseMetrics);
  const stored = await client
    .select({
      id: saved.id, scope_type: saved.scope_type, scope_id: saved.scope_id,
      t1: saved.tier_1_count, t2: saved.tier_2_count, t3: saved.tier_3_count, total: saved.event_count, savedAt: saved.computed_at,
    })
    .from(saved)
    .where(and(
      eq(saved.granularity, 'week'),
      eq(saved.period_start, week),
      inArray(saved.scope_type, ['user', 'function']),
      view === 'all' ? undefined : eq(schema.pulseMetricsVendor.vendor, view),
    ))
    .orderBy(sql`${saved.scope_type} COLLATE "C"`, sql`${saved.scope_id} COLLATE "C"`)
    .for('update');
  const activity = await client
    .select({
      user_id: pc.user_id,
      t1: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 1 THEN 1 ELSE 0 END)`,
      t2: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 2 THEN 1 ELSE 0 END)`,
      t3: sql<number | string>`SUM(CASE WHEN ${pc.tier} = 3 THEN 1 ELSE 0 END)`,
      total: sql<number | string>`COUNT(*)`,
    })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(eq(pc.classifier_status, 'classified'), gte(cm.occurred_at, week), lt(cm.occurred_at, week + WEEK), messageVendor(view)))
    .groupBy(pc.user_id);

  const storedPeople = new Map(stored.filter(r => r.scope_type === 'user').map(r => [r.scope_id, r]));
  const storedDepartments = new Map(stored.filter(r => r.scope_type === 'function').map(r => [r.scope_id, r]));

  const rows: PulseMetric[] = [];
  const save = (scopeType: 'user' | 'function', scopeId: string, c: Counts) => rows.push({
    vendor: view === 'all' ? undefined : view,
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
    computedAt: past.readAt,
  });

  const people = new Map<string, Counts>(storedPeople);
  for (const r of activity) {
    if (!r.user_id) continue;
    const c = { t1: Number(r.t1), t2: Number(r.t2), t3: Number(r.t3), total: Number(r.total) };
    const had = storedPeople.get(r.user_id);
    if (had && (had.total > c.total || same(had, c))) continue;
    people.set(r.user_id, c);
    save('user', r.user_id, c);
  }

  // Judged on what people held before this recount, as the stored department rows were, so one
  // person's new work never hides that somebody else's has gone.
  const settled = past.settle({ start: week, end: week + WEEK }, new Map([...storedPeople].map(([id, c]) => [id, c.total])),
    [...storedDepartments.values()].map(r => ({ id: r.id, department: r.scope_id, count: r.total, savedAt: r.savedAt })), { ruleSince });
  const emptied = new Set(settled.remove);
  const none: Set<string> = new Set();
  for (const department of new Set([...settled.members.keys(), ...settled.keep])) {
    const members = settled.members.get(department) ?? none;
    const had = storedDepartments.get(department);
    const kept = settled.keep.has(department);
    const sum = kept ? { t1: had!.t1, t2: had!.t2, t3: had!.t3, total: had!.total } : { ...NONE };
    const apply = (c: Counts, sign: 1 | -1) => { for (const k of ['t1', 't2', 't3', 'total'] as const) sum[k] += sign * c[k]; };
    for (const id of members) {
      apply(people.get(id) ?? NONE, 1);
      if (kept && !settled.joined.get(department)?.has(id)) apply(storedPeople.get(id) ?? NONE, -1); // only what they gained
    }
    if (kept) for (const id of settled.left.get(department) ?? []) apply(storedPeople.get(id) ?? NONE, -1);
    for (const k of ['t1', 't2', 't3', 'total'] as const) sum[k] = Math.max(0, sum[k]);
    if (sum.total === 0) {
      if (kept) emptied.add(had!.id);
      continue;
    }
    if (had) emptied.delete(had.id);
    if (!same(had, sum)) save('function', department, sum);
  }

  await writeMetrics(client, rows, true);
  if (emptied.size > 0) await client.delete(saved).where(inArray(saved.id, [...emptied]));
}
