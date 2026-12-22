// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Dashboard totals: product breakdown, departments, top users and security posture.
import { and, eq, gte, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { rawAll } from '@/lib/db/raw';

// ─── Dashboard aggregates ─────────────────────────────────────────────────

export async function getSurfaceBreakdown(): Promise<{ chat: number; code: number; agentCowork: number; otelCowork: number }> {
  const db = await getTypedClient();
  // App-clock cutoff string, 7 days back (matches the
  // getSnapshotsForUser/getSnapshotsForPeriod convention in snapshots.ts).
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  // Try analytics_snapshots first (Enterprise mode)
  const asnap = schema.analyticsSnapshots;
  const snapRows = await db
    .select({
      chat: sql<number | string>`coalesce(sum(${asnap.surface_chat}), 0)`,
      code: sql<number | string>`coalesce(sum(${asnap.surface_code}), 0)`,
      cowork: sql<number | string>`coalesce(sum(${asnap.surface_cowork}), 0)`,
    })
    .from(asnap)
    .where(gte(asnap.snapshot_date, cutoffStr));
  // count/bigint->Number (Policy B): SUM() results come back as strings on pg.
  const row = {
    chat: Number(snapRows[0]?.chat ?? 0),
    code: Number(snapRows[0]?.code ?? 0),
    cowork: Number(snapRows[0]?.cowork ?? 0),
  };

  if (row.chat + row.code + row.cowork > 0) {
    return { chat: row.chat, code: row.code, agentCowork: row.cowork, otelCowork: 0 };
  }

  // Fallback: derive from agent data (Max mode)
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;

  // Count cowork vs code from cowork_messages, split by source
  let agentCowork = 0;
  let otelCowork = 0;
  let codeFromAgent = 0;
  try {
    const cm = schema.coworkMessages;
    const cwRows = await db
      .select({
        agentCowork: sql<number | string>`coalesce(sum(case when (${cm.surface} = 'cowork' or ${cm.surface} is null) and ${cm.source} = 'agent' then 1 else 0 end), 0)`,
        otelCowork: sql<number | string>`coalesce(sum(case when (${cm.surface} = 'cowork' or ${cm.surface} is null) and ${cm.source} = 'otel' then 1 else 0 end), 0)`,
        code: sql<number | string>`coalesce(sum(case when ${cm.surface} = 'code' then 1 else 0 end), 0)`,
      })
      .from(cm)
      .where(gte(cm.occurred_at, weekAgo));
    agentCowork = Number(cwRows[0]?.agentCowork ?? 0);
    otelCowork = Number(cwRows[0]?.otelCowork ?? 0);
    codeFromAgent = Number(cwRows[0]?.code ?? 0);
  } catch { /* table may not exist */ }

  // Also count from otel_events (legacy/metadata events)
  const oe = schema.otelEvents;
  const otelRows = await db
    .select({
      chat: sql<number | string>`coalesce(sum(case when ${oe.surface} = 'chat' then 1 else 0 end), 0)`,
      code: sql<number | string>`coalesce(sum(case when ${oe.surface} = 'code' then 1 else 0 end), 0)`,
    })
    .from(oe)
    .where(and(
      gte(oe.occurred_at, weekAgo),
      or(isNull(oe.event_type), notInArray(oe.event_type, ['process_snapshot', 'agent_heartbeat']))
    ));
  const otel = {
    chat: Number(otelRows[0]?.chat ?? 0),
    code: Number(otelRows[0]?.code ?? 0),
  };

  // Include Claude Chat prompts (surface 'chat') in the chat count
  const chatCm = schema.coworkMessages;
  const chatMsgRows = await db
    .select({ count: sql<number | string>`count(*)` })
    .from(chatCm)
    .where(and(eq(chatCm.surface, 'chat'), gte(chatCm.occurred_at, weekAgo)));
  const chatFromAgent = Number(chatMsgRows[0]?.count ?? 0);

  return { chat: otel.chat + chatFromAgent, code: otel.code + codeFromAgent, agentCowork, otelCowork };
}

// ─── Department breakdown (for heatmap) ───────────────────────────────────

export interface DepartmentStats {
  department: string;
  user_count: number;
  active_users: number;
  surface_chat: number;
  surface_code: number;
  surface_cowork: number;
}

export async function getDepartmentBreakdown(): Promise<DepartmentStats[]> {
  const db = await getTypedClient();
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;

  // Count distinct users per department who have used each surface in the
  // last 7 days. Kept as raw SQL (three aliased LEFT JOIN derived tables —
  // already aliased `chat`/`code`/`cowork` in the original, so no unaliased-
  // subquery fix needed here). GROUP BY audit: `COALESCE(u.department,
  // 'Unassigned') as department` is a pure function of the GROUP BY column
  // itself (u.department) — allowed under Postgres strict mode without extra
  // GROUP BY entries; every other SELECT item is a COUNT(DISTINCT ...)
  // aggregate. ORDER BY references the same aggregate expressions directly
  // (not an alias).
  const query = sql`
    SELECT
      COALESCE(u.department, 'Unassigned') as department,
      COUNT(DISTINCT u.id) as user_count,
      COUNT(DISTINCT CASE WHEN u.last_seen_at >= ${weekAgo} THEN u.id END) as active_users,
      COUNT(DISTINCT chat.user_id) as surface_chat,
      COUNT(DISTINCT code.user_id) as surface_code,
      COUNT(DISTINCT cowork.user_id) as surface_cowork
    FROM users u
    LEFT JOIN (
      SELECT DISTINCT user_id FROM cowork_messages WHERE surface = 'chat' AND occurred_at >= ${weekAgo}
    ) chat ON u.id = chat.user_id
    LEFT JOIN (
      SELECT DISTINCT user_id FROM cowork_messages WHERE surface = 'code' AND occurred_at >= ${weekAgo}
    ) code ON u.id = code.user_id
    LEFT JOIN (
      SELECT DISTINCT user_id FROM cowork_messages WHERE surface = 'cowork' AND occurred_at >= ${weekAgo}
    ) cowork ON u.id = cowork.user_id
    WHERE u.department IS NOT NULL
    GROUP BY u.department
    ORDER BY (COUNT(DISTINCT chat.user_id) + COUNT(DISTINCT code.user_id) + COUNT(DISTINCT cowork.user_id)) DESC
  `;
  const rows = await rawAll<{
    department: string; user_count: number | string; active_users: number | string;
    surface_chat: number | string; surface_code: number | string; surface_cowork: number | string;
  }>(db, query);
  // count/bigint->Number (Policy B): COUNT(DISTINCT ...) comes back as a
  // string on pg.
  return rows.map((r) => ({
    department: r.department,
    user_count: Number(r.user_count),
    active_users: Number(r.active_users),
    surface_chat: Number(r.surface_chat),
    surface_code: Number(r.surface_code),
    surface_cowork: Number(r.surface_cowork),
  }));
}

// ─── Top users leaderboard ────────────────────────────────────────────────

export interface TopUser {
  id: string;
  display_name: string | null;
  email: string;
  department: string | null;
  total_activity: number;
  surface_chat: number;
  surface_code: number;
  surface_cowork: number;
}

export async function getTopUsers(limit: number = 5): Promise<TopUser[]> {
  const db = await getTypedClient();
  // App-clock cutoff string, 7 days back.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  // Try analytics_snapshots first (Enterprise mode). GROUP BY audit: the
  // original grouped by u.id alone and selected u.display_name/u.email/
  // u.department bare — valid under Postgres's primary-key functional-
  // dependency extension (u.id is the users PK) but that's a Postgres-only
  // extension, so the three columns are added to GROUP BY explicitly here
  // to hold under strict-GROUP-BY semantics generally, with no behaviour
  // change (they're already 1:1 with u.id).
  const analyticsQuery = sql`
    SELECT
      u.id, u.display_name, u.email, u.department,
      COALESCE(SUM(a.surface_chat), 0) + COALESCE(SUM(a.surface_code), 0) + COALESCE(SUM(a.surface_cowork), 0) as total_activity,
      COALESCE(SUM(a.surface_chat), 0) as surface_chat,
      COALESCE(SUM(a.surface_code), 0) as surface_code,
      COALESCE(SUM(a.surface_cowork), 0) as surface_cowork
    FROM users u
    JOIN analytics_snapshots a ON u.id = a.user_id AND a.snapshot_date >= ${cutoffStr}
    GROUP BY u.id, u.display_name, u.email, u.department
    ORDER BY total_activity DESC
    LIMIT ${limit}
  `;
  const analyticsRows = await rawAll<{
    id: string; display_name: string | null; email: string; department: string | null;
    total_activity: number | string; surface_chat: number | string; surface_code: number | string; surface_cowork: number | string;
  }>(db, analyticsQuery);

  // count/bigint->Number (Policy B): SUM() results come back as strings on pg.
  if (analyticsRows.length > 0) {
    return analyticsRows.map((r) => ({
      id: r.id, display_name: r.display_name, email: r.email, department: r.department,
      total_activity: Number(r.total_activity),
      surface_chat: Number(r.surface_chat),
      surface_code: Number(r.surface_code),
      surface_cowork: Number(r.surface_cowork),
    }));
  }

  // Fallback: derive from messages (Max mode). App-clock weekAgo param.
  try {
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
    const fallbackQuery = sql`
      SELECT
        u.id, u.display_name, u.email, u.department,
        COALESCE(chat.cnt, 0) + COALESCE(code.cnt, 0) + COALESCE(cowork.cnt, 0) as total_activity,
        COALESCE(chat.cnt, 0) as surface_chat,
        COALESCE(code.cnt, 0) as surface_code,
        COALESCE(cowork.cnt, 0) as surface_cowork
      FROM users u
      LEFT JOIN (
        SELECT user_id, COUNT(*) as cnt FROM cowork_messages WHERE surface = 'chat' AND occurred_at >= ${weekAgo} GROUP BY user_id
      ) chat ON u.id = chat.user_id
      LEFT JOIN (
        SELECT user_id, COUNT(*) as cnt FROM cowork_messages WHERE surface = 'code' AND occurred_at >= ${weekAgo} GROUP BY user_id
      ) code ON u.id = code.user_id
      LEFT JOIN (
        SELECT user_id, COUNT(*) as cnt FROM cowork_messages WHERE surface = 'cowork' AND occurred_at >= ${weekAgo} GROUP BY user_id
      ) cowork ON u.id = cowork.user_id
      WHERE COALESCE(chat.cnt, 0) + COALESCE(code.cnt, 0) + COALESCE(cowork.cnt, 0) > 0
      ORDER BY total_activity DESC
      LIMIT ${limit}
    `;
    const rows = await rawAll<{
      id: string; display_name: string | null; email: string; department: string | null;
      total_activity: number | string; surface_chat: number | string; surface_code: number | string; surface_cowork: number | string;
    }>(db, fallbackQuery);
    return rows.map((r) => ({
      id: r.id, display_name: r.display_name, email: r.email, department: r.department,
      total_activity: Number(r.total_activity),
      surface_chat: Number(r.surface_chat),
      surface_code: Number(r.surface_code),
      surface_cowork: Number(r.surface_cowork),
    }));
  } catch { return []; }
}

// ─── Security posture metrics ─────────────────────────────────────────────

export interface SecurityMetrics {
  openAlerts: number;
  resolvedThisWeek: number;
  newThisWeek: number;
  severityCritical: number;
  severityHigh: number;
  severityMedium: number;
  severityLow: number;
  topCategory: string | null;
  topCategoryCount: number;
  topCategoryType: string | null;
}

export async function getEventsLast24hCombined(): Promise<number> {
  const db = await getTypedClient();
  const dayAgo = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  const ce = schema.complianceEvents;
  const oe = schema.otelEvents;

  const [complianceRows, otelRows] = await Promise.all([
    db.select({ count: sql<number | string>`count(*)` }).from(ce).where(gte(ce.ingested_at, dayAgo)),
    db
      .select({ count: sql<number | string>`count(*)` })
      .from(oe)
      .where(
        and(
          gte(oe.occurred_at, dayAgo),
          or(isNull(oe.event_type), notInArray(oe.event_type, ['process_snapshot', 'agent_heartbeat']))
        )
      ),
  ]);

  return Number(complianceRows[0]?.count ?? 0) + Number(otelRows[0]?.count ?? 0);
}

export async function getSecurityMetrics(): Promise<SecurityMetrics> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;

  const openAlertsRows = await db.select({ c: sql<number | string>`count(*)` }).from(a).where(eq(a.status, 'open'));
  const openAlerts = Number(openAlertsRows[0]?.c ?? 0);

  const resolvedRows = await db
    .select({ c: sql<number | string>`count(*)` })
    .from(a)
    .where(and(inArray(a.status, ['resolved', 'dismissed']), gte(a.resolved_at, weekAgo)));
  const resolvedThisWeek = Number(resolvedRows[0]?.c ?? 0);

  const newRows = await db.select({ c: sql<number | string>`count(*)` }).from(a).where(gte(a.generated_at, weekAgo));
  const newThisWeek = Number(newRows[0]?.c ?? 0);

  // Severity split for open alerts
  const severityRows = await db
    .select({ severity: a.severity, c: sql<number | string>`count(*)` })
    .from(a)
    .where(eq(a.status, 'open'))
    .groupBy(a.severity);
  const severityMap: Record<string, number> = {};
  for (const row of severityRows) severityMap[row.severity] = Number(row.c);
  const severityCritical = severityMap['critical'] || 0;
  const severityHigh = severityMap['high'] || 0;
  const severityMedium = severityMap['medium'] || 0;
  const severityLow = severityMap['low'] || 0;

  // Most common alert category from open alerts — PII type or intent category.
  // Extraction via the jsonb `->>` operator (raw table/column names, matching
  // the rawAll convention used elsewhere in lib/db/queries). GROUP BY the full
  // extracted expression rather than a bare alias/column — Postgres strict
  // mode rejects selecting `alert_type` without it being aggregated or in
  // GROUP BY, so it's wrapped in MAX() (this is a display-only "any
  // representative alert_type for the winning category" value).
  const piiExpr = sql`raw_evidence->>'pii_type'`;
  const intentExpr = sql`raw_evidence->>'intent_category'`;
  const categoryExpr = sql`COALESCE(${piiExpr}, ${intentExpr})`;

  const topAlertQuery = sql`
    SELECT ${categoryExpr} AS category, MAX(alert_type) AS alert_type, count(*) AS c
    FROM alerts
    WHERE status = 'open' AND (${piiExpr} IS NOT NULL OR ${intentExpr} IS NOT NULL)
    GROUP BY ${categoryExpr}
    ORDER BY c DESC
    LIMIT 1
  `;
  const topAlertRows = await rawAll<{ category: string | null; alert_type: string | null; c: number | string }>(
    db,
    topAlertQuery,
  );
  const topAlert = topAlertRows[0];

  const topCategory = topAlert?.category || null;
  const topCategoryCount = Number(topAlert?.c ?? 0);
  const topCategoryType = topAlert?.alert_type || null;

  return {
    openAlerts,
    resolvedThisWeek,
    newThisWeek,
    severityCritical,
    severityHigh,
    severityMedium,
    severityLow,
    topCategory,
    topCategoryCount,
    topCategoryType,
  };
}
