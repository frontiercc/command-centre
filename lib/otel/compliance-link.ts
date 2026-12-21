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
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm';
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

/**
 * Takes over a Compliance API row for this prompt, if there is one: same
 * person, product and kind of prompt within two minutes, and the same words
 * when OTel has them. The row becomes OTel's (source, session, prompt id) and
 * keeps its words, flags and reply. Returns the row's id, or null when there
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
    .limit(20);
  const words = p.words ? norm(p.words).slice(0, 500) : null;
  const twin = candidates
    .filter(c => !words || norm(c.content_full ?? '').slice(0, words.length) === words)
    .sort((a, b) => (Number(b.session_id === p.sessionId) - Number(a.session_id === p.sessionId))
      || Math.abs(Number(a.occurred_at) - p.occurredAt) - Math.abs(Number(b.occurred_at) - p.occurredAt))[0];
  if (!twin) return null;
  await tx.update(cm)
    .set({ source: 'otel', session_id: p.sessionId, prompt_id: p.promptId })
    .where(eq(cm.id, twin.id));
  return twin.id;
}

/**
 * Stores the opening of a reply on the prompt it answers: the latest prompt
 * row with this session and prompt id at or before the reply. A later reply
 * in the same turn replaces an earlier one, so the turn keeps its final
 * reply. A helper agent's replies (agent_id set) are not the person's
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
  await tx.update(cm).set({
    reply_opening: reply.opening, reply_words: reply.words,
    reply_has_code: reply.hasCode ? 1 : 0, reply_model: reply.model ?? sql`${cm.reply_model}`,
  }).where(eq(cm.id, target[0].id));
  return { messageId: target[0].id, reply };
}
