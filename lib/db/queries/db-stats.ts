// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Row counts and database size for the admin pages.
import { and, eq, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { OPENAI_SOURCES } from '@/lib/openai/sources';
import { rawAll } from '@/lib/db/raw';

/**
 * Get database health metrics for the settings panel.
 */
export async function getDbStats(): Promise<{
  fileSizeBytes: number;
  coworkCount: number;
  codeCount: number;
  coworkOnlyCount: number;
  /** ChatGPT Chat and Work prompts (cowork_messages, surface 'cowork'); not in coworkOnlyCount. */
  chatgptCount: number;
  /** Codex prompts (cowork_messages, surface 'code'); not in codeCount. */
  codexCount: number;
  otelCount: number;
  complianceCount: number;
  chatCount: number;
  userCount: number;
  latestOtelEventAt: number | null;
}> {
  const db = await getTypedClient();

  // Database size, queried from the server (there is no local file to stat).
  const sizeRows = await rawAll<{ size: number | string }>(db, sql`select pg_database_size(current_database()) as size`);
  const fileSizeBytes = Number(sizeRows[0]?.size ?? 0);

  const cm = schema.coworkMessages;
  const oe = schema.otelEvents;
  const ce = schema.complianceEvents;
  const u = schema.users;

  // Claude Chat prompts share cowork_messages (surface 'chat'); counted apart.
  // So do ChatGPT (surface 'cowork') and Codex (surface 'code') prompts: the
  // Code and Cowork counts are Claude's alone, OpenAI's are their own lines.
  // coworkCount stays the combined non-Chat total, for API compatibility.
  const notChat = or(isNull(cm.surface), sql`${cm.surface} <> 'chat'`);
  const notOpenAi = notInArray(cm.source, [...OPENAI_SOURCES]);
  const [coworkRows, otelRows, complianceRows, userRows, chatRows, codeRows, coworkOnlyRows, latestOtelRows, latestCoworkOtelRows, chatgptRows, codexRows] = await Promise.all([
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(notChat),
    db.select({ count: sql<number | string>`count(*)` }).from(oe),
    db.select({ count: sql<number | string>`count(*)` }).from(ce),
    db.select({ count: sql<number | string>`count(*)` }).from(u),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(eq(cm.surface, 'chat')),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(and(eq(cm.surface, 'code'), notOpenAi)),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(and(eq(cm.surface, 'cowork'), notOpenAi)),
    db.select({ ts: sql<number | string | null>`max(${oe.occurred_at})` }).from(oe),
    db.select({ ts: sql<number | string | null>`max(${cm.occurred_at})` }).from(cm).where(eq(cm.source, 'otel')),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(inArray(cm.source, ['chatgpt_chat', 'chatgpt_work'])),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(eq(cm.source, 'codex')),
  ]);

  const tsA = latestOtelRows[0]?.ts != null ? Number(latestOtelRows[0].ts) : null;
  const tsB = latestCoworkOtelRows[0]?.ts != null ? Number(latestCoworkOtelRows[0].ts) : null;
  const latestOtelEventAt = tsA === null && tsB === null ? null : Math.max(tsA ?? 0, tsB ?? 0);

  // Policy B: count() comes back as a string on pg — coerce.
  return {
    fileSizeBytes,
    coworkCount: Number(coworkRows[0]?.count ?? 0),
    codeCount: Number(codeRows[0]?.count ?? 0),
    coworkOnlyCount: Number(coworkOnlyRows[0]?.count ?? 0),
    chatgptCount: Number(chatgptRows[0]?.count ?? 0),
    codexCount: Number(codexRows[0]?.count ?? 0),
    otelCount: Number(otelRows[0]?.count ?? 0),
    complianceCount: Number(complianceRows[0]?.count ?? 0),
    chatCount: Number(chatRows[0]?.count ?? 0),
    userCount: Number(userRows[0]?.count ?? 0),
    latestOtelEventAt,
  };
}
