// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Where OTel meets the Compliance API session sync (lib/compliance/session-sync.ts),
 * for the Cowork and Claude Code receivers:
 *
 *  - adoptComplianceTwin: a prompt the sync already stored from the
 *    Compliance API (because OTel had not sent it yet) is taken over by the
 *    OTel event instead of a second row being written. The sync reads a
 *    session only once it has been quiet for five minutes, so this is rare.
 *  - storeOtelReply: Claude Code's assistant_response event (sent only with
 *    OTEL_LOG_ASSISTANT_RESPONSES=1) gives the prompt it answers the opening of
 *    Claude's reply, as the Compliance API sync does.
 */
import { and, desc, eq, gte, isNull, like, lte, or, sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { summariseReply, type ReplySummary } from '@/lib/compliance/session-turns';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/** Same window the sync matches with. */
const TWIN_WINDOW_S = 120;
const KEY_CHECK_TTL_MS = 60_000;
let keyCheck: { at: number; set: boolean } | null = null;

/** Whether a Compliance Access Key is set, checked at most once a minute: without one there is nothing to adopt. */
async function complianceKeySet(): Promise<boolean> {
  const now = Date.now();
  if (keyCheck && now - keyCheck.at < KEY_CHECK_TTL_MS) return keyCheck.set;
  let set = false;
  try { set = !!(await getConfigValue('complianceAccessKey')); } catch { set = false; }
  keyCheck = { at: now, set };
  return set;
}

/** For tests. */
export function resetComplianceKeyCheck(): void {
  keyCheck = null;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
/** A shared start this long is the same prompt cut or wrapped differently; a shorter one ("yes", "yes and restart it") is not. */
const PREFIX_CHARS = 40;

/** Pure: whether two copies of a prompt hold the same words. */
export function sameWords(a: string, b: string): boolean {
  const x = norm(a).slice(0, 500);
  const y = norm(b).slice(0, 500);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.length >= PREFIX_CHARS && long.startsWith(short);
}

/**
 * Takes over a Compliance API row for this prompt, if there is one: same
 * person, product and kind of prompt within two minutes, and the same words
 * when OTel has them. The row becomes OTel's (source, session, prompt id) and
 * keeps its words, flags and reply. The tools and session the sync stored with
 * it go, because OTel sends its own. Returns the row's id, or null when there
 * was none and the receiver should insert its own.
 */
export async function adoptComplianceTwin(tx: Tx, p: {
  userId: string; surface: 'cowork' | 'code'; messageType: string; occurredAt: number;
  sessionId: string; promptId: string | null; words: string | null;
}): Promise<string | null> {
  if (!(await complianceKeySet())) return null;
  const cm = schema.coworkMessages;
  const candidates: Array<{ id: string; session_id: string; occurred_at: number; content_full: string | null }> = await tx
    .select({ id: cm.id, session_id: cm.session_id, occurred_at: cm.occurred_at, content_full: cm.content_full })
    .from(cm)
    .where(and(
      eq(cm.source, 'compliance'), eq(cm.user_id, p.userId), eq(cm.surface, p.surface), eq(cm.message_type, p.messageType),
      gte(cm.occurred_at, p.occurredAt - TWIN_WINDOW_S), lte(cm.occurred_at, p.occurredAt + TWIN_WINDOW_S),
    ))
    .limit(200);
  const UUID = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
  const near = candidates
    // A stored Claude Code prompt knows its session, so only that session's telemetry can take it over.
    .filter(c => p.surface !== 'code' || !UUID.test(c.session_id) || c.session_id === p.sessionId)
    .filter(c => !p.words || sameWords(p.words, c.content_full ?? ''));
  // With no words to compare, a prompt is taken over only where one session's could be meant.
  if (!p.words && new Set(near.map(c => c.session_id)).size > 1) return null;
  const exact = (c: { content_full: string | null }) => Number(!!p.words && norm(p.words) === norm(c.content_full ?? ''));
  const twin = near
    .sort((a, b) => exact(b) - exact(a) || (Number(b.session_id === p.sessionId) - Number(a.session_id === p.sessionId))
      || Math.abs(Number(a.occurred_at) - p.occurredAt) - Math.abs(Number(b.occurred_at) - p.occurredAt))[0];
  if (!twin) return null;
  await tx.update(cm)
    .set({ source: 'otel', session_id: p.sessionId, prompt_id: p.promptId })
    .where(eq(cm.id, twin.id));
  const mcp = schema.coworkMcpInvocations;
  await tx.delete(cm).where(and(eq(cm.source, 'compliance'), eq(cm.message_type, 'cowork_tool_metadata'), like(cm.id, `${twin.id}:tool:%`)));
  await tx.delete(mcp).where(and(eq(mcp.source, 'compliance'), like(mcp.id, `${twin.id}:mcp:%`)));
  if (twin.session_id !== p.sessionId) await dropEmptySession(tx, twin.session_id, p.sessionId);
  return twin.id;
}

/** Removes a session the sync made once OTel's session holds all its prompts; its uploaded files' names move across. */
export async function dropEmptySession(tx: Tx, from: string, to: string): Promise<void> {
  const cs = schema.coworkSessions;
  const left = await tx.select({ id: schema.coworkMessages.id }).from(schema.coworkMessages).where(eq(schema.coworkMessages.session_id, from)).limit(1);
  if (left[0]) return;
  const old: Array<{ files: string | null }> = await tx.select({ files: cs.files_uploaded }).from(cs).where(and(eq(cs.id, from), eq(cs.source, 'compliance'))).limit(1);
  if (!old[0]) return;
  if (old[0].files) {
    const names = (json: string | null | undefined): string[] => { try { const v = JSON.parse(json ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
    const now: Array<{ files: string | null }> = await tx.select({ files: cs.files_uploaded }).from(cs).where(eq(cs.id, to)).limit(1);
    await tx.update(cs).set({ files_uploaded: JSON.stringify([...new Set([...names(now[0]?.files), ...names(old[0].files)])]) }).where(eq(cs.id, to));
  }
  // Spec-driven steps go with the prompts; the session taking over keeps its own where it has the same one.
  await tx.execute(sql`INSERT INTO code_spec_steps (user_id, session_id, product, approach, step, feature, first_at, last_at) SELECT user_id, ${to}, product, approach, step, feature, first_at, last_at FROM code_spec_steps WHERE session_id = ${from} ON CONFLICT DO NOTHING`);
  await tx.delete(schema.codeSpecSteps).where(eq(schema.codeSpecSteps.session_id, from));
  await tx.delete(schema.replyOutcomeSessions).where(eq(schema.replyOutcomeSessions.session_id, from));
  await tx.delete(schema.coworkSessionStats).where(eq(schema.coworkSessionStats.session_id, from));
  await tx.delete(cs).where(eq(cs.id, from));
}

/**
 * Stores the opening of a reply on the prompt it answers: the latest prompt
 * row with this session and prompt id at or before the reply. A later reply
 * in the same turn replaces an earlier one, never the other way round, so the
 * turn keeps its final reply however they arrive. A helper agent's replies (agent_id set) are not the person's
 * conversation and are skipped by the caller. Returns the prompt's id and the
 * summary, or null when nothing was stored.
 */
export async function storeOtelReply(tx: Tx, p: {
  sessionId: string; promptId: string | null; messageType: string; occurredAt: number;
  response: string | null; model: string | null;
}): Promise<{ messageId: string; reply: ReplySummary } | null> {
  if (!p.promptId || !p.response || p.response === '<REDACTED>') return null;
  const reply = summariseReply(p.response, p.model);
  if (!reply) return null;
  const cm = schema.coworkMessages;
  const target: Array<{ id: string }> = await tx
    .select({ id: cm.id })
    .from(cm)
    .where(and(
      eq(cm.session_id, p.sessionId), eq(cm.prompt_id, p.promptId), eq(cm.message_type, p.messageType),
      lte(cm.occurred_at, p.occurredAt),
    ))
    .orderBy(desc(cm.occurred_at))
    .limit(1);
  if (!target[0]) return null;
  const written = await tx.update(cm).set({
    reply_at: p.occurredAt, reply_opening: reply.opening, reply_words: reply.words,
    reply_has_code: reply.hasCode ? 1 : 0, reply_model: reply.model ?? sql`${cm.reply_model}`,
  }).where(and(eq(cm.id, target[0].id), or(isNull(cm.reply_at), lte(cm.reply_at, p.occurredAt)))).returning({ id: cm.id });
  if (!written[0]) return null;
  return { messageId: target[0].id, reply };
}
