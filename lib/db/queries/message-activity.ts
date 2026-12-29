// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Flagged counts, sessions per week and recent messages across the products.
import { and, desc, eq, gte, isNull, or, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';

export async function getCoworkFlaggedCount(): Promise<number> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const rows = await db
    .select({ count: sql<number | string>`count(*)` })
    .from(cm)
    .where(and(eq(cm.flagged, 1), eq(cm.surface, 'cowork')));
  return Number(rows[0]?.count ?? 0);
}

export async function getCodeFlaggedCount(): Promise<number> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const rows = await db
    .select({ count: sql<number | string>`count(*)` })
    .from(cm)
    .where(and(eq(cm.flagged, 1), eq(cm.surface, 'code')));
  return Number(rows[0]?.count ?? 0);
}

/**
 * Average sessions per week per surface over the last 4 weeks, "active-weeks aware":
 * total sessions in the window ÷ weeks since that surface's first activity (capped at 4),
 * so a newly-active surface isn't diluted by empty pre-adoption weeks. One-decimal values.
 *   cowork → distinct cowork_messages.session_id (cowork surface)
 *   code   → code_session_stats rows (one row per session)
 *   chat   → distinct Claude Chat conversations (cowork_messages surface 'chat')
 */
export async function getAvgSessionsPerWeek(): Promise<{ cowork: number; code: number; chat: number }> {
  const db = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const windowStart = now - 28 * 24 * 3600;
  const WEEK = 7 * 24 * 3600;

  const avg = (count: number, firstSeen: number | null): number => {
    if (!count || firstSeen == null) return 0;
    const weeksActive = Math.min(4, Math.max(1, Math.ceil((now - firstSeen) / WEEK)));
    return Math.round((count / weeksActive) * 10) / 10;
  };

  const cm = schema.coworkMessages;
  const css = schema.codeSessionStats;

  // No date-bucket/table-valued SQL here: plain
  // count()/min() aggregates via the query builder.
  const coworkFilter = and(or(eq(cm.surface, 'cowork'), isNull(cm.surface)), sql`${cm.session_id} != ''`);
  const chatFilter = and(eq(cm.surface, 'chat'), sql`${cm.session_id} != ''`);

  const [
    coworkCountRows, coworkFirstRows,
    codeCountRows, codeFirstRows,
    chatCountRows, chatFirstRows,
  ] = await Promise.all([
    db.select({ c: sql<number | string>`count(distinct ${cm.session_id})` }).from(cm).where(and(coworkFilter, gte(cm.occurred_at, windowStart))),
    db.select({ f: sql<number | string | null>`min(${cm.occurred_at})` }).from(cm).where(coworkFilter),
    db.select({ c: sql<number | string>`count(*)` }).from(css).where(gte(css.last_at, windowStart)),
    db.select({ f: sql<number | string | null>`min(${css.first_at})` }).from(css),
    db.select({ c: sql<number | string>`count(distinct ${cm.session_id})` }).from(cm).where(and(chatFilter, gte(cm.occurred_at, windowStart))),
    db.select({ f: sql<number | string | null>`min(${cm.occurred_at})` }).from(cm).where(chatFilter),
  ]);

  // Policy B: count()/min() come back as strings on pg — coerce.
  const toNum = (v: number | string | null | undefined): number | null => (v == null ? null : Number(v));
  const cowork = avg(Number(coworkCountRows[0]?.c ?? 0), toNum(coworkFirstRows[0]?.f));
  const code = avg(Number(codeCountRows[0]?.c ?? 0), toNum(codeFirstRows[0]?.f));
  const chatAvg = avg(Number(chatCountRows[0]?.c ?? 0), toNum(chatFirstRows[0]?.f));

  return { cowork, code, chat: chatAvg };
}

export async function getRecentCoworkMessages(limit: number = 100, receivedAfter?: number): Promise<Array<{
  user_id: string | null;
  surface: string;
  /** Which product the event came from (Claude Cowork, Claude Code, ChatGPT Chat, ChatGPT Work, Codex). */
  product: string;
  message_type: string;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
}>> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const rows = await db
    .select({
      user_id: cm.user_id,
      surface: sql<string>`coalesce(${cm.surface}, 'cowork')`,
      product: sql<string>`CASE ${cm.source} WHEN 'chatgpt_chat' THEN 'ChatGPT Chat' WHEN 'chatgpt_work' THEN 'ChatGPT Work' WHEN 'codex' THEN 'Codex'
        ELSE CASE WHEN ${cm.surface} = 'code' THEN 'Claude Code' ELSE 'Claude Cowork' END END`,
      message_type: cm.message_type,
      flagged: cm.flagged,
      flag_reason: cm.flag_reason,
      occurred_at: cm.occurred_at,
    })
    .from(cm)
    // Claude Chat prompts (surface 'chat') come through getRecentChatMessages.
    .where(and(or(isNull(cm.surface), sql`${cm.surface} <> 'chat'`),
      receivedAfter === undefined ? undefined : sql`COALESCE(${cm.ingested_at}, ${cm.occurred_at}) > ${receivedAfter}`))
    .orderBy(desc(cm.occurred_at))
    .limit(limit);
  return rows as Array<{ user_id: string | null; surface: string; product: string; message_type: string; flagged: number; flag_reason: string | null; occurred_at: number }>;
}

export async function getCodeEventCount(): Promise<number> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
  const rows = await db
    .select({ count: sql<number | string>`count(*)` })
    .from(cm)
    .where(and(eq(cm.surface, 'code'), gte(cm.occurred_at, weekAgo)));
  return Number(rows[0]?.count ?? 0);
}
