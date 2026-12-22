// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Decides whether a record carries spend: a ChatGPT reply, a Codex turn or an hourly cost.
import { replyOutputNames } from '@/lib/otel/output-name';
import { isPlainEmail } from '@/lib/email/address';
import type { OpenAiSource } from '../sources';
import { type Envelope, type ConversationMessageRecord, toSeconds, type CodexTurnRecord, type CostsRecord } from './records';

/** A spend record ready to store. No text. */
export type SpendRow =
  | {
      kind: 'reply';
      id: string; sessionId: string; source: OpenAiSource; email: string; model: string | null; occurredAt: number;
      /** Files the export lists on the reply. No files field is 0. */
      filesCount: number;
      /** Their names, masked (lib/otel/output-name.ts). Never the reply's text. Null when none. */
      fileNames: string | null;
    }
  | {
      kind: 'turn';
      id: string; sessionId: string; email: string; model: string | null; startedAt: number; completedAt: number | null;
      uncachedInput: number; cachedInput: number; output: number;
      credits: number | null; openaiCostUsd: number | null; automation: boolean;
    }
  | {
      kind: 'cost';
      id: string; email: string | null; agentName: string | null; hourStart: number;
      product: string; client: string | null; model: string | null;
      input: number; cachedInput: number; output: number;
      costUsd: number | null; credits: number | null; billedIn: 'USD' | 'CREDITS';
    };

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
const money = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
/**
 * OpenAI's own dollar figure for a Codex turn. It reports two amounts apart:
 * `estimated_cost_usd` for the part billed in credits and `cost_usd` for usage
 * billed directly in dollars (it never folds one into the other), so the
 * turn's figure is their sum. Null only when it sends neither.
 */
function openAiTurnUsd(estimatedCreditUsd: unknown, nativeUsd: unknown): number | null {
  const est = money(estimatedCreditUsd), usd = money(nativeUsd);
  return est === null && usd === null ? null : (est ?? 0) + (usd ?? 0);
}

/**
 * Decides whether a record carries spend: a ChatGPT reply (its model and
 * time), a Codex turn, or an hourly cost. Pure, like interpretRecord.
 *
 * A cost billed in credits is valued at OpenAI's estimated dollar figure; if a
 * credit line carries none, the record's dollar cost is unknown (null) rather
 * than guessed. A cost with no plain email keeps no person: its spend still
 * counts in totals. A ChatGPT Work turn in the Codex turn log is skipped:
 * Work's spend arrives in COSTS under ChatGPT.
 */
export function interpretSpend(raw: unknown, floors: { cowork: number; code: number }): SpendRow | null {
  const rec = raw as Envelope;
  if (!rec || typeof rec !== 'object') return null;

  if (rec.type === 'CONVERSATION_MESSAGE') {
    const r = rec as ConversationMessageRecord;
    const m = r.message;
    if (m?.author?.type !== 'assistant' || !m.id || !r.conversation?.id) return null;
    const email = r.actor?.user_email ?? '';
    if (!isPlainEmail(email)) return null;
    const occurredAt = toSeconds(m.created_at) ?? toSeconds(r.timestamp);
    if (occurredAt === null || occurredAt < floors.cowork) return null;
    return {
      kind: 'reply', id: `chatgpt-reply:${m.id}`, sessionId: `chatgpt:${r.conversation.id}`,
      source: r.conversation.mode === 'work' ? 'chatgpt_work' : 'chatgpt_chat',
      email, model: m.author.model ?? null, occurredAt,
      // OpenAI lists files on a reply only when it made some, so a reply with no files field made
      // none. NULL stays for rows stored before the count was kept.
      filesCount: Array.isArray(m.files) ? m.files.length : 0,
      // What the reply made, by name only, as for a Claude Cowork output.
      fileNames: replyOutputNames((m.files ?? []).map(f => f.name)),
    };
  }

  if (rec.type === 'CODEX_TURN') {
    const p = (rec as CodexTurnRecord).payload;
    const key = p?.turn_key ?? p?.turn_id;
    if (!p || !key) return null;
    // OpenAI sends the session and thread IDs only "when available" (its own
    // example turn has neither), so a turn without them is still kept: it
    // falls back to the thread, then stands as a session of its own.
    const session = p.session_id ?? p.thread_id ?? `turn:${key}`;
    if ((p.product_client_id ?? '').startsWith('CODEX_WORK_')) return null;
    const email = rec.actor?.user_email ?? '';
    if (!isPlainEmail(email)) return null;
    const startedAt = toSeconds(p.started_at) ?? toSeconds(rec.timestamp);
    if (startedAt === null || startedAt < floors.code) return null;
    return {
      kind: 'turn', id: `codex-turn:${key}`, sessionId: `codex:${session}`, email, model: p.model ?? null,
      startedAt, completedAt: toSeconds(p.completed_at),
      uncachedInput: count(p.token_usage?.uncached_input_tokens),
      cachedInput: count(p.token_usage?.cached_input_tokens),
      output: count(p.token_usage?.output_tokens),
      credits: money(p.credits), openaiCostUsd: openAiTurnUsd(p.estimated_cost_usd, p.cost_usd),
      automation: (p.tags ?? []).includes('automation'),
    };
  }

  if (rec.type === 'COSTS') {
    const r = rec as CostsRecord;
    const p = r.payload;
    if (!p || !rec.event_id || !p.product) return null;
    const dayS = p.day ? toSeconds(`${p.day}T00:00:00Z`) : null;
    const hourStart = dayS !== null && typeof p.hour === 'number'
      ? dayS + p.hour * 3600
      : (() => { const t = toSeconds(rec.timestamp); return t === null ? null : t - (t % 3600); })();
    if (hourStart === null) return null;
    if (hourStart + 3600 <= (p.product === 'codex' ? floors.code : floors.cowork)) return null;
    let costUsd: number | null = 0;
    let credits: number | null = null;
    let billedIn: 'USD' | 'CREDITS' = 'USD';
    for (const line of p.measures?.billing ?? []) {
      const value = money(line.cost?.value);
      if (line.cost?.unit === 'CREDITS') {
        billedIn = 'CREDITS';
        credits = (credits ?? 0) + (value ?? 0);
        const est = money(line.estimated_cost_usd?.value);
        costUsd = costUsd === null || est === null ? null : costUsd + est;
      } else {
        costUsd = costUsd === null || value === null ? null : costUsd + value;
      }
    }
    const email = p.identity?.email ?? '';
    const u = p.measures?.usage;
    return {
      kind: 'cost', id: `openai-cost:${rec.event_id}`,
      email: isPlainEmail(email) ? email : null,
      agentName: p.identity?.agent?.name ?? null,
      hourStart, product: p.product, client: p.client ?? null, model: p.model ?? null,
      input: count(u?.text_input_tokens), cachedInput: count(u?.text_cached_input_tokens), output: count(u?.text_output_tokens),
      costUsd, credits, billedIn,
    };
  }
  return null;
}
