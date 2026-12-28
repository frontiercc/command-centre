// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Daily analytics snapshots and the adoption trend built from them.
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { rawAll } from '@/lib/db/raw';
import { promptClause } from '@/lib/dashboard/product-sql';

export interface AnalyticsSnapshot {
  id: string;
  user_id: string;
  snapshot_date: string;
  conversations: number;
  messages_sent: number;
  projects_created: number;
  files_uploaded: number;
  artifacts_created: number;
  skills_used: number;
  connectors_used: number;
  code_commits: number;
  code_prs: number;
  code_lines: number;
  surface_chat: number;
  surface_code: number;
  surface_cowork: number;
}

// ─── Analytics Snapshots ──────────────────────────────────────────────────

export async function getSnapshotsForUser(userId: string, days: number = 30): Promise<AnalyticsSnapshot[]> {
  const db = await getTypedClient();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  const asnap = schema.analyticsSnapshots;
  const rows = await db
    .select()
    .from(asnap)
    .where(and(eq(asnap.user_id, userId), gte(asnap.snapshot_date, cutoffStr)))
    .orderBy(asc(asnap.snapshot_date));
  if (rows.length > 0) return rows as AnalyticsSnapshot[];

  // Fallback: synthesise daily snapshots from the prompts in cowork_messages (Claude Chat is surface 'chat').
  // The UTC date-bucket fragment is reused across all three UNION
  // ALL branches + the outer GROUP BY; the derived table in FROM is aliased
  // (`AS daily`) — Postgres (ANSI-strict) rejects an unaliased FROM subquery.
  try {
    const cutoffTs = Math.floor(cutoff.getTime() / 1000);
    // AT TIME ZONE 'UTC' is required: to_char formats in the Postgres SESSION
    // timezone — without this, buckets shift by a day near midnight UTC on any
    // non-UTC-configured Postgres server.
    const dateExpr = sql`to_char(to_timestamp(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
    const query = sql`
      SELECT
        ${userId} as user_id,
        day as snapshot_date,
        SUM(chat + code + cowork) as messages_sent,
        0 as conversations,
        0 as code_commits,
        0 as code_prs,
        SUM(chat) as surface_chat,
        SUM(code) as surface_code,
        SUM(cowork) as surface_cowork
      FROM (
        SELECT ${dateExpr} as day, COUNT(*) as chat, 0 as code, 0 as cowork
        FROM cowork_messages WHERE user_id = ${userId} AND surface = 'chat' AND occurred_at >= ${cutoffTs} AND ${sql.raw(promptClause())} GROUP BY day
        UNION ALL
        SELECT ${dateExpr} as day, 0 as chat, COUNT(*) as code, 0 as cowork
        FROM cowork_messages WHERE user_id = ${userId} AND surface = 'code' AND occurred_at >= ${cutoffTs} AND ${sql.raw(promptClause())} GROUP BY day
        UNION ALL
        SELECT ${dateExpr} as day, 0 as chat, 0 as code, COUNT(*) as cowork
        FROM cowork_messages WHERE user_id = ${userId} AND surface = 'cowork' AND occurred_at >= ${cutoffTs} AND ${sql.raw(promptClause())} GROUP BY day
      ) AS daily
      GROUP BY day
      ORDER BY snapshot_date ASC
    `;
    const rawRows = await rawAll<{
      user_id: string; snapshot_date: string; messages_sent: number | string;
      conversations: number | string; code_commits: number | string; code_prs: number | string;
      surface_chat: number | string; surface_code: number | string; surface_cowork: number | string;
    }>(db, query);
    // count/bigint->Number (Policy B): SUM() results come back as strings on pg.
    return rawRows.map((r) => ({
      ...r,
      messages_sent: Number(r.messages_sent),
      conversations: Number(r.conversations),
      code_commits: Number(r.code_commits),
      code_prs: Number(r.code_prs),
      surface_chat: Number(r.surface_chat),
      surface_code: Number(r.surface_code),
      surface_cowork: Number(r.surface_cowork),
    })) as AnalyticsSnapshot[];
  } catch { return []; }
}

export async function getSnapshotsForPeriod(days: number = 7): Promise<AnalyticsSnapshot[]> {
  const db = await getTypedClient();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  const asnap = schema.analyticsSnapshots;
  const rows = await db
    .select()
    .from(asnap)
    .where(gte(asnap.snapshot_date, cutoffStr))
    .orderBy(asc(asnap.snapshot_date));
  return rows as AnalyticsSnapshot[];
}

export async function getAdoptionTrend(days: number = 7): Promise<Array<{
  date: string;
  surface_chat: number;
  surface_code: number;
  surface_cowork: number;
}>> {
  const db = await getTypedClient();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];
  // Upper bound: never plot the future. A future-dated row (bad seed data, a
  // client with a wrong clock) would otherwise pass the >= cutoff filter and
  // stretch the chart's window forward with zero-filled days.
  const todayStr = new Date().toISOString().split('T')[0];

  // Try analytics_snapshots first (Enterprise mode)
  const asnap = schema.analyticsSnapshots;
  const snapshotRows = await db
    .select({
      date: asnap.snapshot_date,
      surface_chat: sql<number | string>`sum(${asnap.surface_chat})`,
      surface_code: sql<number | string>`sum(${asnap.surface_code})`,
      surface_cowork: sql<number | string>`sum(${asnap.surface_cowork})`,
    })
    .from(asnap)
    .where(and(gte(asnap.snapshot_date, cutoffStr), lte(asnap.snapshot_date, todayStr)))
    .groupBy(asnap.snapshot_date)
    .orderBy(asc(asnap.snapshot_date));
  // count/bigint->Number (Policy B): SUM() results come back as strings on pg.
  const snapshots = snapshotRows.map((r) => ({
    date: r.date,
    surface_chat: Number(r.surface_chat),
    surface_code: Number(r.surface_code),
    surface_cowork: Number(r.surface_cowork),
  }));

  // Merge strategy (not short-circuit): build the live fallback across the WHOLE
  // window first, then overlay any analytics_snapshots per-date below. This stops
  // a sparse/stale snapshot batch (e.g. a single old day) from blanking the graph —
  // every window day without a snapshot still shows live-derived activity.
  // (Merge behaviour preserved exactly across this conversion.)

  // Fallback: derive from cowork_messages + otel_events (Max mode)
  const cutoffUnix = Math.floor(cutoff.getTime() / 1000);
  // The UTC date-bucket fragment is reused in both the SELECT and
  // GROUP BY of each raw query below.
  // AT TIME ZONE 'UTC' is required: to_char formats in the Postgres SESSION
  // timezone — without this, buckets shift by a day near midnight UTC on any
  // non-UTC-configured Postgres server.
  const dateExpr = sql`to_char(to_timestamp(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

  // Get cowork activity by day (only actual cowork, not code)
  const coworkByDay = await rawAll<{ date: string; cnt: number | string }>(db, sql`
    SELECT ${dateExpr} as date, COUNT(DISTINCT user_id) as cnt
    FROM cowork_messages WHERE occurred_at >= ${cutoffUnix} AND (surface = 'cowork' OR surface IS NULL)
    GROUP BY ${dateExpr}
  `);

  // Get code activity by day (from cowork_messages with surface='code' + otel_events)
  const codeByDay = await rawAll<{ date: string; cnt: number | string }>(db, sql`
    SELECT ${dateExpr} as date, COUNT(*) as cnt
    FROM cowork_messages WHERE occurred_at >= ${cutoffUnix} AND surface = 'code'
    GROUP BY ${dateExpr}
  `);

  // Get chat activity by day (Claude Chat prompts, surface='chat')
  const chatByDay = await rawAll<{ date: string; cnt: number | string }>(db, sql`
    SELECT ${dateExpr} as date, COUNT(*) as cnt
    FROM cowork_messages WHERE occurred_at >= ${cutoffUnix} AND surface = 'chat'
    GROUP BY ${dateExpr}
  `);

  // Merge all surfaces by date
  const dateMap = new Map<string, { surface_chat: number; surface_code: number; surface_cowork: number }>();
  for (const r of coworkByDay) {
    const entry = dateMap.get(r.date) || { surface_chat: 0, surface_code: 0, surface_cowork: 0 };
    entry.surface_cowork = Number(r.cnt);
    dateMap.set(r.date, entry);
  }
  for (const r of codeByDay) {
    const entry = dateMap.get(r.date) || { surface_chat: 0, surface_code: 0, surface_cowork: 0 };
    entry.surface_code = Number(r.cnt);
    dateMap.set(r.date, entry);
  }
  for (const r of chatByDay) {
    const entry = dateMap.get(r.date) || { surface_chat: 0, surface_code: 0, surface_cowork: 0 };
    entry.surface_chat += Number(r.cnt);
    dateMap.set(r.date, entry);
  }

  // Overlay analytics_snapshots — authoritative for the dates they cover, but
  // only for those dates (live fallback fills every other day in the window).
  for (const s of snapshots) {
    dateMap.set(s.date, {
      surface_chat: s.surface_chat,
      surface_code: s.surface_code,
      surface_cowork: s.surface_cowork,
    });
  }

  return Array.from(dateMap.entries())
    .map(([date, counts]) => ({ date, ...counts }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
