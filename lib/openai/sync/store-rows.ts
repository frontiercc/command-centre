// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Writes one reply, activity or spend record.
import { and, desc, eq, inArray, lte, ne } from 'drizzle-orm';
import { summariseReply } from '@/lib/compliance/session-turns';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import type { OpenAiSource } from '../sources';
import type { ReplyRow, ActivityRow } from './interpret';
import type { OpenAiSyncStats } from './stats';
import type { SpendRow } from './interpret-spend';

export type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

const isPrompt = () => inArray(schema.coworkMessages.message_type, ['cowork_user_message', 'code_user_message']);

/**
 * Keeps a reply's first 50 words on the prompt it answered: the latest prompt in the same
 * conversation or Codex session at or before the reply. A later reply before the next prompt
 * replaces it, so the prompt keeps the final reply, as for Claude's; an earlier one delivered late
 * or again does not. Returns the prompt it was written to, or null when nothing was written.
 */
export async function storeReply(tx: TypedClient, reply: ReplyRow): Promise<{ promptId: string; userId: string; source: OpenAiSource; opening: string } | null> {
  const summary = summariseReply(reply.text, reply.model);
  if (!summary) return null;
  const m = schema.coworkMessages;
  const target = (await tx.select({ id: m.id, user_id: m.user_id, source: m.source, reply_at: m.reply_at, opening: m.reply_opening }).from(m)
    .where(and(eq(m.session_id, reply.sessionId), isPrompt(), lte(m.occurred_at, reply.occurredAt)))
    .orderBy(desc(m.occurred_at), desc(m.seq)).limit(1))[0];
  if (!target || !target.user_id) return null;
  if (target.reply_at !== null && Number(target.reply_at) > reply.occurredAt) return null;
  if (Number(target.reply_at) === reply.occurredAt && target.opening === summary.opening) return null; // the same reply again
  await tx.update(m).set({
    reply_at: reply.occurredAt, reply_opening: summary.opening, reply_words: summary.words, reply_has_code: summary.hasCode ? 1 : 0, reply_model: summary.model,
  }).where(eq(m.id, target.id));
  return { promptId: target.id, userId: target.user_id, source: target.source as OpenAiSource, opening: summary.opening };
}

/** A prompt that arrives after its own reply takes that reply from the prompt before it, where it was kept meanwhile. */
export async function takeOverReply(tx: TypedClient, promptId: string, sessionId: string, occurredAt: number): Promise<void> {
  const m = schema.coworkMessages;
  const before = (await tx.select({ id: m.id, at: m.reply_at, opening: m.reply_opening, words: m.reply_words, code: m.reply_has_code, model: m.reply_model }).from(m)
    .where(and(eq(m.session_id, sessionId), isPrompt(), lte(m.occurred_at, occurredAt), ne(m.id, promptId)))
    .orderBy(desc(m.occurred_at), desc(m.seq)).limit(1))[0];
  if (!before || before.at === null || Number(before.at) <= occurredAt) return;
  await tx.update(m).set({ reply_at: before.at, reply_opening: before.opening, reply_words: before.words, reply_has_code: before.code, reply_model: before.model }).where(eq(m.id, promptId));
  await tx.update(m).set({ reply_at: null, reply_opening: null, reply_words: null, reply_has_code: null, reply_model: null }).where(eq(m.id, before.id));
}

/**
 * Puts a skill or connector on the S&C Board unclaimed, as Claude's telemetry
 * does at ingest, so the person who built it can claim it. An entry already
 * there (claimed, official or Claude's) is left as it is.
 */
async function registerOnBoard(tx: TypedClient, name: string, type: 'skill' | 'connector', surface: string): Promise<void> {
  const nowSec = Math.floor(Date.now() / 1000);
  await tx.insert(schema.skillLibraryEntries).values({
    name, type, surface, source: 'org', is_published: 0, created_at: nowSec, updated_at: nowSec,
  }).onConflictDoNothing();
}

/** Stores a skill use or connector call; a repeated delivery is a no-op. */
export async function storeActivity(tx: TypedClient, a: ActivityRow, userId: string, stats: OpenAiSyncStats): Promise<void> {
  if (a.kind === 'skills') {
    for (const skill of a.skills) {
      const inserted = await tx.insert(schema.coworkSkillInvocations).values({
        id: `chatgpt-skill:${a.messageId}:${skill}`,
        user_id: userId,
        session_id: a.sessionId,
        skill_name: skill,
        occurred_at: a.occurredAt,
        // ChatGPT picks a skill for its reply; nobody typed it.
        invocation_type: 'agent_chained',
        source: a.source,
        surface: a.surface,
      }).onConflictDoNothing().returning({ id: schema.coworkSkillInvocations.id });
      if (inserted.length > 0) {
        stats.skillUses++;
        await registerOnBoard(tx, skill, 'skill', a.surface);
      }
    }
    return;
  }
  const inserted = await tx.insert(schema.coworkMcpInvocations).values({
    id: a.id,
    user_id: userId,
    session_id: a.sessionId,
    mcp_server: a.server,
    mcp_tool: a.tool,
    occurred_at: a.occurredAt,
    source: a.source,
    surface: a.surface,
  }).onConflictDoNothing().returning({ id: schema.coworkMcpInvocations.id });
  if (inserted.length > 0) {
    stats.connectorCalls++;
    await registerOnBoard(tx, a.server, 'connector', a.surface);
  }
}

/** Stores a ChatGPT reply, Codex turn or hourly cost; a repeated delivery is a no-op. */
export async function storeSpend(tx: TypedClient, s: SpendRow, userId: string | null, stats: OpenAiSyncStats): Promise<void> {
  if (s.kind === 'reply') {
    if (!userId) return;
    const inserted = await tx.insert(schema.openaiReplies).values({
      id: s.id, user_id: userId, session_id: s.sessionId, source: s.source, model: s.model, occurred_at: s.occurredAt,
      files_count: s.filesCount,
      file_names: s.fileNames,
    }).onConflictDoNothing().returning({ id: schema.openaiReplies.id });
    if (inserted.length > 0) stats.replies++;
    return;
  }
  if (s.kind === 'turn') {
    if (!userId) return;
    const inserted = await tx.insert(schema.codexTurns).values({
      id: s.id, user_id: userId, session_id: s.sessionId, model: s.model,
      started_at: s.startedAt, completed_at: s.completedAt,
      uncached_input_tokens: s.uncachedInput, cached_input_tokens: s.cachedInput, output_tokens: s.output,
      credits: s.credits === null ? null : String(s.credits),
      openai_cost_usd: s.openaiCostUsd === null ? null : String(s.openaiCostUsd),
      automation: s.automation ? 1 : 0,
    }).onConflictDoNothing().returning({ id: schema.codexTurns.id });
    if (inserted.length > 0) stats.codexTurns++;
    return;
  }
  const inserted = await tx.insert(schema.openaiCosts).values({
    id: s.id, user_id: userId, agent_name: s.agentName, hour_start: s.hourStart,
    product: s.product, client: s.client, model: s.model,
    input_tokens: s.input, cached_input_tokens: s.cachedInput, output_tokens: s.output,
    cost_usd: s.costUsd === null ? null : String(s.costUsd),
    credits: s.credits === null ? null : String(s.credits),
    billed_in: s.billedIn,
  }).onConflictDoNothing().returning({ id: schema.openaiCosts.id });
  if (inserted.length > 0) stats.costRecords++;
}
