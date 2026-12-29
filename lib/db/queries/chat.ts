// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Claude Chat prompts.
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';

// ─── Chat Messages ──────────────────────────────────────────────────────

// Claude Chat prompts are stored in cowork_messages with surface 'chat'
// (one session per conversation), so Work Pulse classifies them like any
// other prompt. These helpers read them back in the Chat shape.

export interface ChatMessage {
  id: string;
  conversation_id: string | null;
  user_id: string | null;
  prompt_text: string;
  prompt_length: number;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  agent_id: string | null;
  source: string;
}

/** The Claude Chat prompt rows: surface 'chat' in cowork_messages. */
function chatPromptWhere() {
  const cm = schema.coworkMessages;
  return and(eq(cm.surface, 'chat'), eq(cm.message_type, 'cowork_user_message'));
}

export async function getChatMessages(filters: {
  userId?: string;
  conversationId?: string;
  flaggedOnly?: boolean;
  dateFrom?: number;
  dateTo?: number;
  limit?: number;
  offset?: number;
} = {}): Promise<ChatMessage[]> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const u = schema.users;

  const conditions = [chatPromptWhere()];
  if (filters.userId) conditions.push(eq(cm.user_id, filters.userId));
  if (filters.conversationId) conditions.push(eq(cm.session_id, filters.conversationId));
  if (filters.flaggedOnly) conditions.push(eq(cm.flagged, 1));
  if (filters.dateFrom) conditions.push(gte(cm.occurred_at, filters.dateFrom));
  if (filters.dateTo) conditions.push(lte(cm.occurred_at, filters.dateTo));
  const where = and(...conditions);

  const limit = filters.limit || 100;
  const offset = filters.offset || 0;

  const rows = await db
    .select({
      id: cm.id,
      conversation_id: cm.session_id,
      user_id: cm.user_id,
      prompt_text: sql<string>`coalesce(${cm.content_full}, ${cm.content_preview}, '')`,
      prompt_length: sql<number | string>`char_length(coalesce(${cm.content_full}, ''))`,
      flagged: cm.flagged,
      flag_reason: cm.flag_reason,
      occurred_at: cm.occurred_at,
      ingested_at: cm.ingested_at,
      agent_id: cm.agent_id,
      source: cm.source,
      user_display_name: u.display_name,
    })
    .from(cm)
    .leftJoin(u, eq(cm.user_id, u.id))
    .where(where)
    .orderBy(desc(cm.occurred_at))
    .limit(limit)
    .offset(offset);

  return rows.map((r) => ({ ...r, prompt_length: Number(r.prompt_length) })) as ChatMessage[];
}

export async function getChatMessageCount(): Promise<number> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const rows = await db.select({ count: sql<number | string>`count(*)` }).from(cm).where(chatPromptWhere());
  return Number(rows[0]?.count ?? 0);
}

/** Flagged chat prompts — all time, or since `sinceUnix` (occurred_at >=) when given. */
export async function getChatFlaggedCount(sinceUnix?: number): Promise<number> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const where = sinceUnix === undefined
    ? and(chatPromptWhere(), eq(cm.flagged, 1))
    : and(chatPromptWhere(), eq(cm.flagged, 1), gte(cm.occurred_at, sinceUnix));
  const rows = await db.select({ count: sql<number | string>`count(*)` }).from(cm).where(where);
  return Number(rows[0]?.count ?? 0);
}

export async function getRecentChatMessages(limit: number = 50, receivedAfter?: number): Promise<Array<{
  user_id: string | null;
  prompt_length: number;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
}>> {
  const db = await getTypedClient();
  const cm = schema.coworkMessages;
  const rows = await db
    .select({
      user_id: cm.user_id,
      prompt_length: sql<number | string>`char_length(coalesce(${cm.content_full}, ''))`,
      flagged: cm.flagged,
      flag_reason: cm.flag_reason,
      occurred_at: cm.occurred_at,
    })
    .from(cm)
    .where(and(chatPromptWhere(), receivedAfter === undefined ? undefined : sql`COALESCE(${cm.ingested_at}, ${cm.occurred_at}) > ${receivedAfter}`))
    .orderBy(desc(cm.occurred_at))
    .limit(limit);
  return rows.map((r) => ({ ...r, prompt_length: Number(r.prompt_length) })) as Array<{ user_id: string | null; prompt_length: number; flagged: number; flag_reason: string | null; occurred_at: number }>;
}
