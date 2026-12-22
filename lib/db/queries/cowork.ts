// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Cowork and Code messages and sessions, with Cowork project and file figures.
import { and, asc, desc, eq, gte, isNotNull, notInArray, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText, textToJsonValue } from '../json';
import { rawAll } from '@/lib/db/raw';
import { excludeClaudeChat } from './shared';

export async function getCoworkSessionCount(): Promise<number> {
  const db = await getTypedClient();
  const oe = schema.otelEvents;
  const rows = await db.select({ count: sql<number | string>`count(distinct ${oe.session_id})` }).from(oe);
  return Number(rows[0]?.count ?? 0);
}

export async function getCoworkSessionCountThisWeek(): Promise<number> {
  const db = await getTypedClient();
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60;
  const cm = schema.coworkMessages;

  // Work sessions: Cowork and Claude in Office (both surface 'cowork'; Office
  // rows carry `product`). Claude Code shares this table (surface 'code') and is
  // counted on its own card, so it is left out here.
  const coworkRows = await db
    .select({ count: sql<number | string>`count(distinct ${cm.session_id})` })
    .from(cm)
    .where(and(gte(cm.occurred_at, weekAgo), sql`${cm.session_id} != ''`, sql`COALESCE(${cm.surface}, 'cowork') = 'cowork'`));
  const coworkCount = Number(coworkRows[0]?.count ?? 0);
  if (coworkCount > 0) return coworkCount;

  // Fallback: otel_events if no cowork data
  const oe = schema.otelEvents;
  const otelRows = await db
    .select({ count: sql<number | string>`count(distinct ${oe.session_id})` })
    .from(oe)
    .where(and(gte(oe.occurred_at, weekAgo), isNotNull(oe.session_id), sql`${oe.session_id} != ''`));
  return Number(otelRows[0]?.count ?? 0);
}

// ─── Cowork Messages ─────────────────────────────────────────────────────

export interface CoworkMessage {
  id: string;
  session_id: string;
  user_id: string | null;
  agent_id: string | null;
  message_type: string;
  role: string | null;
  content_preview: string | null;
  content_full: string | null;
  tool_name: string | null;
  tool_input_preview: string | null;
  tool_output_preview: string | null;
  token_usage: string | null;
  model: string | null;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  surface: string;
}

export interface CoworkSession {
  id: string;
  conversation_id: string;
  org_id: string | null;
  user_id: string | null;
  agent_id: string | null;
  session_name: string | null;
  model: string | null;
  initial_message: string | null;
  user_selected_folders: string | null;
  tools_available: string | null;
  mcp_servers: string | null;
  git_diff_summary: string | null;
  git_diff_full: string | null;
  files_changed: number;
  started_at: number | null;
  ended_at: number | null;
  created_at: number;
  files_touched?: string[] | string | null;
  project_name?: string | null;
}

// insertCoworkMessage and upsertCoworkSession have no app caller since the
// retired agent's ingest routes were removed; the tests use them as fixture
// writers. The OTel receivers write these tables directly.
export async function insertCoworkMessage(msg: Omit<CoworkMessage, 'ingested_at'>): Promise<void> {
  const db = await getTypedClient();
  const t = schema.coworkMessages;
  await db
    .insert(t)
    .values({
      id: msg.id,
      session_id: msg.session_id,
      user_id: msg.user_id,
      agent_id: msg.agent_id,
      message_type: msg.message_type,
      role: msg.role,
      content_preview: msg.content_preview,
      content_full: msg.content_full,
      tool_name: msg.tool_name,
      tool_input_preview: msg.tool_input_preview,
      tool_output_preview: msg.tool_output_preview,
      // Policy A write inverse: parse the JSON string for pg's jsonb codec.
      token_usage: textToJsonValue(msg.token_usage) as never,
      model: msg.model,
      flagged: msg.flagged,
      flag_reason: msg.flag_reason,
      occurred_at: msg.occurred_at,
      surface: msg.surface || 'cowork',
    })
    // INSERT OR IGNORE equivalent — Drizzle's onConflictDoNothing() emits
    // Postgres `ON CONFLICT DO NOTHING`.
    .onConflictDoNothing();
}

export async function upsertCoworkSession(session: Partial<CoworkSession> & { id: string; conversation_id: string }): Promise<void> {
  const db = await getTypedClient();
  const t = schema.coworkSessions;

  // jsonb columns: hand Drizzle the raw value (its jsonb codec serialises it).
  const jsonbCol = (v: unknown): unknown =>
    v === null || v === undefined ? null : v;
  // files_touched is a TEXT column — always store the JSON text.
  const filesText = session.files_touched != null ? JSON.stringify(session.files_touched) : null;

  // Deduplicating JSON-array merge on conflict: cast the TEXT to jsonb and use
  // jsonb_array_elements_text/jsonb_agg (table-valued functions).
  const filesMerge = sql`CASE
        WHEN excluded.files_touched IS NULL THEN ${t.files_touched}
        WHEN ${t.files_touched} IS NULL THEN excluded.files_touched
        ELSE (
          SELECT jsonb_agg(DISTINCT v)::text FROM (
            SELECT jsonb_array_elements_text(${t.files_touched}::jsonb) AS v
            UNION
            SELECT jsonb_array_elements_text(excluded.files_touched::jsonb) AS v
          ) s
        )
      END`;

  await db
    .insert(t)
    .values({
      id: session.id,
      conversation_id: session.conversation_id,
      org_id: session.org_id ?? null,
      user_id: session.user_id ?? null,
      agent_id: session.agent_id ?? null,
      session_name: session.session_name ?? null,
      model: session.model ?? null,
      initial_message: session.initial_message ?? null,
      user_selected_folders: jsonbCol(session.user_selected_folders) as never,
      tools_available: jsonbCol(session.tools_available) as never,
      mcp_servers: jsonbCol(session.mcp_servers) as never,
      git_diff_summary: session.git_diff_summary ?? null,
      git_diff_full: session.git_diff_full ?? null,
      files_changed: session.files_changed ?? 0,
      started_at: session.started_at ?? null,
      ended_at: session.ended_at ?? null,
      files_touched: filesText,
      project_name: session.project_name ?? null,
    })
    .onConflictDoUpdate({
      target: t.id,
      set: {
        user_id: sql`COALESCE(excluded.user_id, ${t.user_id})`,
        started_at: sql`COALESCE(excluded.started_at, ${t.started_at})`,
        ended_at: sql`COALESCE(excluded.ended_at, ${t.ended_at})`,
        git_diff_summary: sql`COALESCE(excluded.git_diff_summary, ${t.git_diff_summary})`,
        git_diff_full: sql`COALESCE(excluded.git_diff_full, ${t.git_diff_full})`,
        files_changed: sql`COALESCE(excluded.files_changed, ${t.files_changed})`,
        files_touched: filesMerge,
        project_name: sql`COALESCE(excluded.project_name, ${t.project_name})`,
      },
    });
}

const COWORK_MESSAGES_EXCLUDED_TYPES = [
  'cowork_api_request', 'cowork_api_error', 'cowork_tool_summary',
  'cowork_message', 'cowork_session_init', 'cowork_tool_metadata',
];

export async function getCoworkMessages(sessionId: string, limit: number = 100): Promise<CoworkMessage[]> {
  const db = await getTypedClient();
  const t = schema.coworkMessages;
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.session_id, sessionId), notInArray(t.message_type, COWORK_MESSAGES_EXCLUDED_TYPES)))
    .orderBy(asc(t.occurred_at))
    .limit(limit);
  // Policy A: token_usage normalised to a JSON string.
  return rows.map((r) => ({ ...r, token_usage: jsonToText(r.token_usage) })) as CoworkMessage[];
}

export async function getRecentCoworkSessions(limit: number = 20): Promise<CoworkSession[]> {
  const db = await getTypedClient();
  const t = schema.coworkSessions;
  const rows = await db.select().from(t).orderBy(desc(t.created_at)).limit(limit);
  // Policy A: first read site for these three jsonb columns (write-side
  // handling already lives in upsertCoworkSession) — normalise to
  // a JSON string, same as every other jsonb column in
  // this migration.
  return rows.map((r) => ({
    ...r,
    user_selected_folders: jsonToText(r.user_selected_folders),
    tools_available: jsonToText(r.tools_available),
    mcp_servers: jsonToText(r.mcp_servers),
  })) as CoworkSession[];
}

export async function getCoworkMessageCount(): Promise<number> {
  const db = await getTypedClient();
  const t = schema.coworkMessages;
  const rows = await db.select({ count: sql<number | string>`count(*)` }).from(t).where(excludeClaudeChat(t));
  return Number(rows[0]?.count ?? 0);
}

export async function hasCoworkContent(): Promise<boolean> {
  const db = await getTypedClient();
  const t = schema.coworkMessages;
  const rows = await db.select({ one: sql<number>`1` }).from(t).limit(1);
  return rows.length > 0;
}

// ─── Cowork Project & File Analytics ─────────────────────────────────────

export async function getCoworkProjectStats(since: number): Promise<Array<{ project_name: string; session_count: number; user_count: number }>> {
  const db = await getTypedClient();
  const t = schema.coworkSessions;
  const rows = await db
    .select({
      project_name: t.project_name,
      session_count: sql<number>`count(*)`,
      user_count: sql<number>`count(distinct ${t.user_id})`,
    })
    .from(t)
    .where(and(isNotNull(t.project_name), gte(t.started_at, since)))
    .groupBy(t.project_name)
    .orderBy(sql`count(*) desc`)
    .limit(20);
  return rows.map((r) => ({
    project_name: r.project_name as string,
    session_count: Number(r.session_count),
    user_count: Number(r.user_count),
  }));
}

export async function getCoworkActiveProjectCount(since: number): Promise<number> {
  const db = await getTypedClient();
  const t = schema.coworkSessions;
  const rows = await db
    .select({ count: sql<number>`count(distinct ${t.project_name})` })
    .from(t)
    .where(and(isNotNull(t.project_name), gte(t.started_at, since)));
  return Number(rows[0]?.count ?? 0);
}

export async function getCoworkTopFiles(since: number, limit = 20): Promise<Array<{ file_path: string; session_count: number }>> {
  const db = await getTypedClient();
  // Table-valued JSON expansion over the TEXT files_touched column:
  // jsonb_array_elements_text(...::jsonb).
  const query = sql`SELECT je.value AS file_path, COUNT(DISTINCT cs.id) AS session_count
            FROM cowork_sessions cs
            CROSS JOIN LATERAL jsonb_array_elements_text(cs.files_touched::jsonb) AS je(value)
            WHERE cs.files_touched IS NOT NULL AND cs.started_at >= ${since}
            GROUP BY je.value
            ORDER BY session_count DESC
            LIMIT ${limit}`;
  const rows = await rawAll<{ file_path: string; session_count: number | string }>(db, query);
  return rows.map((r) => ({ file_path: String(r.file_path), session_count: Number(r.session_count) }));
}

export async function getCoworkUserProjects(userId: string, since: number): Promise<Array<{
  project_name: string; session_count: number; files: string[];
}>> {
  const db = await getTypedClient();
  const query = sql`SELECT cs.project_name, COUNT(DISTINCT cs.id) AS session_count,
                   jsonb_agg(DISTINCT je.value)::text AS file_list
            FROM cowork_sessions cs
            LEFT JOIN LATERAL jsonb_array_elements_text(cs.files_touched::jsonb) AS je(value) ON true
            WHERE cs.user_id = ${userId} AND cs.project_name IS NOT NULL AND cs.started_at >= ${since}
            GROUP BY cs.project_name
            ORDER BY session_count DESC`;
  const rows = await rawAll<{ project_name: string; session_count: number | string; file_list: string | null }>(db, query);
  return rows.map((r) => ({
    project_name: r.project_name,
    session_count: Number(r.session_count),
    files: r.file_list ? (JSON.parse(r.file_list) as unknown[]).filter((f) => f !== null) as string[] : [],
  }));
}

export async function getCoworkUserSessions(userId: string, since: number, limit = 20): Promise<Array<{
  id: string; project_name: string | null; files_touched_count: number;
  started_at: number; ended_at: number | null;
}>> {
  const db = await getTypedClient();
  const lenExpr = sql`CASE WHEN files_touched IS NOT NULL THEN jsonb_array_length(files_touched::jsonb) ELSE 0 END`;
  const query = sql`SELECT id, project_name, ${lenExpr} AS files_touched_count, started_at, ended_at
                    FROM cowork_sessions
                    WHERE user_id = ${userId} AND started_at >= ${since}
                    ORDER BY started_at DESC
                    LIMIT ${limit}`;
  const rows = await rawAll<{
    id: string; project_name: string | null; files_touched_count: number | string;
    started_at: number | string; ended_at: number | string | null;
  }>(db, query);
  // Raw reads: Postgres returns bigint columns (started_at/ended_at) as strings,
  // so coerce to number to preserve the numeric contract.
  return rows.map((r) => ({
    id: r.id,
    project_name: r.project_name,
    files_touched_count: Number(r.files_touched_count),
    started_at: Number(r.started_at),
    ended_at: r.ended_at === null || r.ended_at === undefined ? null : Number(r.ended_at),
  }));
}
