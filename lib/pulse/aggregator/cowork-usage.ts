// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// One person's Cowork spend and failed-tool share over a window.
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';

/**
 * Sum cost_usd from OTel-sourced cowork_api_request rows for a user over a window.
 * Returns 0 when no rows exist (COALESCE in SQL).
 */
export async function getCoworkCostUsd(
  userId: string,
  windowStart: number,
  windowEnd: number,
): Promise<number> {
  const client = await getTypedClient();
  const t = schema.coworkMessages;
  const rows = await client
    .select({ cowork_cost: sql<number | string>`COALESCE(SUM(${t.cost_usd}), 0)` })
    .from(t)
    .where(and(
      eq(t.user_id, userId),
      eq(t.message_type, 'cowork_api_request'),
      gte(t.occurred_at, windowStart),
      lte(t.occurred_at, windowEnd),
    ));
  return Number(rows[0]?.cowork_cost ?? 0);
}

/**
 * Compute friction index (failed tools / total tools) for a user over a window.
 * Only counts rows where message_type = 'cowork_tool_metadata' as the denominator,
 * and tool_success = 0 as the numerator.
 * Returns null when total_tools = 0 (no tool data yet).
 */
export async function getCoworkFrictionIndex(
  userId: string,
  windowStart: number,
  windowEnd: number,
): Promise<number | null> {
  const client = await getTypedClient();
  const t = schema.coworkMessages;
  const rows = await client
    .select({
      failed_tools: sql<number | string>`COUNT(*) FILTER (WHERE ${t.tool_success} = 0)`,
      total_tools: sql<number | string>`COUNT(*) FILTER (WHERE ${t.message_type} = 'cowork_tool_metadata')`,
    })
    .from(t)
    .where(and(eq(t.user_id, userId), gte(t.occurred_at, windowStart), lte(t.occurred_at, windowEnd)));

  const row = rows[0];
  const totalTools = Number(row?.total_tools ?? 0);
  if (!row || totalTools === 0) return null;
  return Number(row.failed_tools ?? 0) / totalTools;
}
