// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The daily Work Pulse run: department figures grouped by users.department.
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { setConfigValue } from '@/lib/config';
import { computeOtiForUsers } from '@/lib/pulse/metrics/oti';
import { computeDdsForUsers } from '@/lib/pulse/metrics/dds';
import { averageOfBatch, countConfirmedCapabilities, getTierCountsForUsers, otiValueMap } from '@/lib/pulse/aggregator/counts';
import { writeMetric } from '@/lib/pulse/aggregator/write-metric';

/**
 * Daily aggregation:
 *   - Compute OTI, DDS per function (grouped by users.department).
 *   - Write to pulse_metrics with scope_type='function', scope_id = department name.
 */
export async function runDailyAggregation(): Promise<void> {
  const client = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const SEVEN_DAYS = 7 * 24 * 60 * 60;

  console.log('[PulseAggregator] Running daily aggregation...');

  // Distinct departments that have any users
  const departments = (await client
    .selectDistinct({ department: schema.users.department })
    .from(schema.users)
    .where(and(isNotNull(schema.users.department), ne(schema.users.department, ''))))
    .map(r => r.department as string);

  const periodStart = now - SEVEN_DAYS;
  const periodEnd = now;

  for (const department of departments) {
    // All users in this department
    const memberIds = (await client
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.department, department))).map(r => r.id);

    if (memberIds.length === 0) continue;

    // Batch OTI/DDS across department members instead of one query pair per
    // member — same "average of member values, nulls excluded" semantics.
    const oti = averageOfBatch(otiValueMap(await computeOtiForUsers(memberIds)), memberIds);
    const dds = averageOfBatch(await computeDdsForUsers(memberIds), memberIds);

    const counts = await getTierCountsForUsers(client, memberIds, periodStart, periodEnd + 1);

    await writeMetric(client, {
      scopeType: 'function',
      scopeId: department,
      periodStart,
      periodEnd,
      oti,
      dds,
      psr: await countConfirmedCapabilities(client, memberIds),
      ors: null,  // ORS is not computed at function level in v1
      tier1Count: counts.t1,
      tier2Count: counts.t2,
      tier3Count: counts.t3,
      eventCount: counts.total,
    });
  }

  await setConfigValue('pulseAggregatorDailyLastRun', new Date().toISOString());
  console.log('[PulseAggregator] Daily aggregation complete.');
}
