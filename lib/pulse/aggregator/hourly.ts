// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The hourly Work Pulse run: people, teams, departments, weekly rows, vendor rows, then event detection.
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { computeOtiForUsers } from '@/lib/pulse/metrics/oti';
import { computeDdsForUsers } from '@/lib/pulse/metrics/dds';
import { computeTeamOrsDetail, computeDeptOrsDetail } from '@/lib/pulse/metrics/ors';
import { detectFrontierPushes } from '@/lib/pulse/events/frontier';
import { detectCapabilityCreation } from '@/lib/pulse/events/capability';
import { weekStart } from '@/lib/pulse/period';
import { readDepartmentMembers } from '@/lib/pulse/department-members';
import { SPLIT_VENDORS } from '@/lib/pulse/vendor-filter';
import { hasOpenAiData } from '@/lib/dashboard/queries';
import {
  averageOfBatch, countConfirmedCapabilities, getClassificationIdsSince, getTierCountsByUser,
  getTierCountsForUsers, NO_TIER_COUNTS, otiValueMap,
} from '@/lib/pulse/aggregator/counts';
import { collectAndSave } from '@/lib/db/save-in-batches';
import { aggregateVendor, refreshPastWeeks } from '@/lib/pulse/aggregator/vendor';
import { writeMetrics, type PulseMetric } from '@/lib/pulse/aggregator/write-metric';

/** Longer than the longest call to Claude with its retries. */
const GRADING_OVERLAP_MS = 15 * 60 * 1000;

/**
 * Hourly aggregation:
 *   - Compute OTI and DDS per user, write to pulse_metrics (scope_type='user').
 *   - Compute OTI, DDS, ORS, PSR per team, write to pulse_metrics (scope_type='team').
 *   - Run frontier push and capability creation detection on new classifications.
 */
export async function runHourlyAggregation(): Promise<void> {
  const client = await getTypedClient();
  const save = (rows: PulseMetric[]) => writeMetrics(client, rows);
  const now = Math.floor(Date.now() / 1000);
  const SEVEN_DAYS = 7 * 24 * 60 * 60;

  console.log('[PulseAggregator] Running hourly aggregation...');

  // ── Per-user metrics ──────────────────────────────────────────────────────

  const users = await client
    .selectDistinct({ user_id: schema.pulseClassifications.user_id })
    .from(schema.pulseClassifications)
    .where(eq(schema.pulseClassifications.classifier_status, 'classified'));

  const periodStart = now - SEVEN_DAYS;
  const periodEnd = now;

  // Build a map of user_id → pulse_start_at for per-user window floors
  const userPrefs = await client
    .select({ user_id: schema.pulseUserPrefs.user_id, pulse_start_at: schema.pulseUserPrefs.pulse_start_at })
    .from(schema.pulseUserPrefs)
    .where(isNotNull(schema.pulseUserPrefs.pulse_start_at));
  const startDateMap = new Map(userPrefs.map(p => [p.user_id, p.pulse_start_at as number]));

  const userIds = users.map(u => u.user_id);
  const otiByUser = await computeOtiForUsers(userIds);
  const ddsByUser = await computeDdsForUsers(userIds);
  // One query for everyone on the standard rolling window. Only a person with
  // their own later start date (pulse_start_at) needs a query of their own.
  const rollingCountsByUser = await getTierCountsByUser(client, periodStart, periodEnd + 1);

  await collectAndSave(save, async (add) => {
    for (const { user_id } of users) {
      const otiRes = otiByUser.get(user_id) ?? null;
      const oti = otiRes && otiRes.value !== null ? otiRes.value : null;
      const dds = ddsByUser.get(user_id) ?? null;

      const pulseStartAt = startDateMap.get(user_id) ?? null;
      const effectiveStart = pulseStartAt !== null ? Math.max(periodStart, pulseStartAt) : periodStart;

      const counts = effectiveStart === periodStart
        ? rollingCountsByUser.get(user_id) ?? NO_TIER_COUNTS
        : await getTierCountsForUsers(client, [user_id], effectiveStart, periodEnd + 1);

      await add({
        scopeType: 'user',
        scopeId: user_id,
        periodStart: effectiveStart,
        periodEnd,
        oti,
        // OTI v2 provenance is per-user (the "Early read" badge + active-day quality).
        otiEarlyRead: otiRes?.earlyRead ?? false,
        otiActiveDays: otiRes?.activeDaysCurrent ?? null,
        dds,
        psr: await countConfirmedCapabilities(client, [user_id]),
        ors: null,    // ORS is team-scoped only
        tier1Count: counts.t1,
        tier2Count: counts.t2,
        tier3Count: counts.t3,
        eventCount: counts.total,
      });
    }
  });

  // ── Per-team metrics ──────────────────────────────────────────────────────

  const teams = (await client
    .selectDistinct({ team_id: schema.users.team_id })
    .from(schema.users)
    .where(isNotNull(schema.users.team_id)))
    .map(r => r.team_id as string);

  await collectAndSave(save, async (add) => {
    for (const team_id of teams) {
      // Collect member IDs for count aggregation
      const memberIds = (await client
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.team_id, team_id))).map(r => r.id);

      // Batch OTI/DDS across team members instead of computeTeamOti/computeTeamDds'
      // internal per-member loop — same "average of member values, nulls excluded" semantics.
      const oti = averageOfBatch(otiValueMap(await computeOtiForUsers(memberIds)), memberIds);
      const dds = averageOfBatch(await computeDdsForUsers(memberIds), memberIds);
      const orsDetail = await computeTeamOrsDetail(team_id);

      const counts = await getTierCountsForUsers(client, memberIds, periodStart, periodEnd + 1);

      await add({
        scopeType: 'team',
        scopeId: team_id,
        periodStart,
        periodEnd,
        oti,
        dds,
        psr: await countConfirmedCapabilities(client, memberIds),
        ors: orsDetail?.ors ?? null,
        tier1Count: counts.t1,
        tier2Count: counts.t2,
        tier3Count: counts.t3,
        eventCount: counts.total,
        orsBreadth: orsDetail?.breadth ?? null,
        orsOverlap: orsDetail?.overlap ?? null,
        orsPropagation: orsDetail?.propagation ?? null,
      });
    }
  });

  // ── Per-department metrics (OTI, DDS, PSR, ORS) ──────────────────────────
  // Who counts in each: lib/pulse/department-members.ts. A department only a
  // login account with no activity names has a row too, with nothing in it.

  const departments = await readDepartmentMembers(client);
  for (const r of await client
    .selectDistinct({ department: schema.adminUsers.department })
    .from(schema.adminUsers)
    .where(and(isNotNull(schema.adminUsers.department), ne(schema.adminUsers.department, '')))) {
    if (!departments.has(r.department as string)) departments.set(r.department as string, []);
  }

  await collectAndSave(save, async (add) => {
    for (const [department, deptMemberIds] of departments) {

      const dOti = averageOfBatch(otiValueMap(await computeOtiForUsers(deptMemberIds)), deptMemberIds);
      const dDds = averageOfBatch(await computeDdsForUsers(deptMemberIds), deptMemberIds);
      const dOrsDetail = await computeDeptOrsDetail(department);

      const dCounts = await getTierCountsForUsers(client, deptMemberIds, periodStart, periodEnd + 1);

      await add({
        scopeType: 'function',
        scopeId: department,
        periodStart,
        periodEnd,
        oti: dOti,
        dds: dDds,
        psr: await countConfirmedCapabilities(client, deptMemberIds),
        ors: dOrsDetail?.ors ?? null,
        tier1Count: dCounts.t1,
        tier2Count: dCounts.t2,
        tier3Count: dCounts.t3,
        eventCount: dCounts.total,
        orsBreadth: dOrsDetail?.breadth ?? null,
        orsOverlap: dOrsDetail?.overlap ?? null,
        orsPropagation: dOrsDetail?.propagation ?? null,
      });
    }
  });

  // ── Weekly rows (calendar-week trend, upserted) ───────────────────────────
  // Volume-only: tier counts + event_count + inline dds for the window
  // [weekStart(now), now]. oti/psr/ors have their own window semantics and
  // are left null on weekly rows — the weekly trend cares about volume +
  // delegation mix, not those metrics' bespoke lookback windows.

  const wkStart = weekStart(now);

  const weeklyDds = (t1: number, t2: number, t3: number, total: number): number | null =>
    total > 0 ? (3 * t3 + 2 * t2 + t1) / total : null;

  const weeklyCountsByUser = await getTierCountsByUser(client, wkStart, now + 1);
  await collectAndSave(save, async (add) => {
    for (const { user_id } of users) {
      const counts = weeklyCountsByUser.get(user_id) ?? NO_TIER_COUNTS;
      await add({
        scopeType: 'user',
        scopeId: user_id,
        periodStart: wkStart,
        periodEnd: now,
        oti: null,
        dds: weeklyDds(counts.t1, counts.t2, counts.t3, counts.total),
        psr: null,
        ors: null,
        tier1Count: counts.t1,
        tier2Count: counts.t2,
        tier3Count: counts.t3,
        eventCount: counts.total,
        granularity: 'week',
      });
    }
  });

  await collectAndSave(save, async (add) => {
    for (const team_id of teams) {
      const memberIds = (await client
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.team_id, team_id))).map(r => r.id);
      const counts = await getTierCountsForUsers(client, memberIds, wkStart, now + 1);
      await add({
        scopeType: 'team',
        scopeId: team_id,
        periodStart: wkStart,
        periodEnd: now,
        oti: null,
        dds: weeklyDds(counts.t1, counts.t2, counts.t3, counts.total),
        psr: null,
        ors: null,
        tier1Count: counts.t1,
        tier2Count: counts.t2,
        tier3Count: counts.t3,
        eventCount: counts.total,
        granularity: 'week',
      });
    }
  });

  await collectAndSave(save, async (add) => {
    for (const [department, deptMemberIds] of departments) {
      const counts = await getTierCountsForUsers(client, deptMemberIds, wkStart, now + 1);
      await add({
        scopeType: 'function',
        scopeId: department,
        periodStart: wkStart,
        periodEnd: now,
        oti: null,
        dds: weeklyDds(counts.t1, counts.t2, counts.t3, counts.total),
        psr: null,
        ors: null,
        tier1Count: counts.t1,
        tier2Count: counts.t2,
        tier3Count: counts.t3,
        eventCount: counts.total,
        granularity: 'week',
      });
    }
  });

  // ── Per-vendor rows (Claude / OpenAI), only while OpenAI data exists ──────
  const openai = await hasOpenAiData();
  if (openai) for (const vendor of SPLIT_VENDORS) await aggregateVendor(client, vendor, now, startDateMap, departments);

  // ── Completed weeks ───────────────────────────────────────────────────────
  // Recounted from the prompts graded since the last run, so a week that gains
  // some late (an OpenAI backfill, or the classifier catching up) is brought up
  // to date. All of them the first time a view is counted, every view together,
  // so All always agrees with Claude and OpenAI. The overlap covers a prompt
  // stamped before the last run and stored after it; counting a week twice
  // gives the same answer.
  // The first run settles rows an older version saved. pulseWeeksSettling is
  // "R:N" until it finishes (rows saved before R put people where they were when
  // the row was saved, rows saved before N know login accounts only), so one cut
  // short can tell those rows from its own. Migration 0080 asks for it on an
  // upgrade with "R:"; N is when this version first runs. It is a value of its
  // own so an older instance still finishing a run can't overwrite it.
  const start = Math.floor(Date.now() / 1000) - 1;
  const gradedSince = Math.max(0, Number(await getConfigValue('pulseWeeksGradedSince')) || 0);
  const asked = /^(\d+):(\d*)$/.exec((await getConfigValue('pulseWeeksSettling')) || '');
  const settle = asked !== null || gradedSince === 0;
  const ruleSince = asked ? Number(asked[1]) : settle ? start : 0;
  const recordsSince = asked?.[2] ? Number(asked[2]) : settle ? start : 0;
  if (settle) await setConfigValue('pulseWeeksSettling', `${ruleSince}:${recordsSince}`);
  const allSince = settle ? 0 : gradedSince;
  const vendorSince = Number(await getConfigValue('pulseVendorWeeksGradedSince')) || 0;
  const weeksRunStart = Math.floor(Date.now() / 1000);
  await refreshPastWeeks(client, openai ? ['all', ...SPLIT_VENDORS] : ['all'], now, openai ? Math.min(allSince, vendorSince) : allSince, ruleSince, recordsSince);
  const gradedFrom = String(weeksRunStart - GRADING_OVERLAP_MS / 1000);
  await setConfigValue('pulseWeeksGradedSince', gradedFrom);
  if (settle) await setConfigValue('pulseWeeksSettling', '');
  if (openai) await setConfigValue('pulseVendorWeeksGradedSince', gradedFrom);

  // ── Event detection ───────────────────────────────────────────────────────
  // detectFrontierPushes/detectCapabilityCreation each open their OWN withTx
  // internally (3.7a) — kept here as sequential top-level awaited calls, NOT
  // wrapped in any aggregator-level withTx, to avoid tripping the re-entrancy
  // guard (lib/db/with-tx.ts).

  // From a little before the last run began: a prompt is stamped when its batch
  // goes to Claude and stored when the answer is back, minutes later at worst
  // (Run now on Admin → Work Pulse can overlap this job). Detection skips what
  // it has already recorded.
  const lastRun = Date.parse((await getConfigValue('pulseAggregatorLastRun')) || '');
  const newClassificationIds = await getClassificationIdsSince(client, Number.isNaN(lastRun) ? null : new Date(lastRun - GRADING_OVERLAP_MS).toISOString());

  if (newClassificationIds.length > 0) {
    await detectFrontierPushes(newClassificationIds);
    await detectCapabilityCreation(newClassificationIds);
  }

  await setConfigValue('pulseAggregatorLastRun', new Date(now * 1000).toISOString());
  console.log('[PulseAggregator] Hourly aggregation complete.');
}
