// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Each hourly run writes a fresh copy of every active person's Developer Pulse figures, and every
// page and report reads only the newest. Older copies are removed after KEEP_SECONDS, and only
// where a newer copy of the same figures exists: someone who stopped keeps their last one until
// the 30-day clean-up (lib/retention/cleanup.ts), as before. The organisation's and departments'
// rows are few and stay their 30 days: the weekly briefing compares with the organisation's row
// from a week before.
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawGet } from '@/lib/db/raw';

const KEEP_SECONDS = 2 * 86_400;

/**
 * Removes people's superseded hourly figures, oldest first, a batch at a time so no statement holds
 * the table for long. Stops at the budget; what is left goes on later runs.
 */
export async function pruneOldPersonMetrics(
  nowS = Math.floor(Date.now() / 1000),
  { budgetMs = 60_000, batch = 50_000 }: { budgetMs?: number; batch?: number } = {},
): Promise<number> {
  const db = await getTypedClient();
  const started = Date.now();
  let removed = 0;
  for (const [table, sameVendor] of [['code_metrics', sql``], ['code_metrics_vendor', sql`AND newer.vendor = old.vendor`]] as const) {
    const t = sql.raw(table);
    let after = 0;
    while (Date.now() - started < budgetMs) {
      const done = await rawGet<{ n: number | string; last: number | string | null }>(db, sql`
        WITH superseded AS MATERIALIZED (
          SELECT old.id FROM ${t} old
           WHERE old.id > ${after} AND old.scope_type = 'user' AND old.granularity <> 'week' AND old.computed_at < ${nowS - KEEP_SECONDS}
             AND EXISTS (
               SELECT 1 FROM ${t} newer
                WHERE newer.scope_type = 'user' AND newer.scope_id = old.scope_id AND newer.granularity = old.granularity ${sameVendor}
                  AND newer.computed_at > old.computed_at AND newer.computed_at <= ${nowS})
           ORDER BY old.id
           LIMIT ${batch}
        ), gone AS (
          DELETE FROM ${t} WHERE id IN (SELECT id FROM superseded) RETURNING id
        )
        SELECT COUNT(*) AS n, MAX(id) AS last FROM gone`);
      const n = Number(done?.n ?? 0);
      removed += n;
      if (n < batch) break;
      after = Number(done!.last);
    }
  }
  return removed;
}
