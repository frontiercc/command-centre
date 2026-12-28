// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * How the AI's answers landed, added up for the organisation or one person,
 * per surface (Developer Pulse: Claude Code and Codex; Work Pulse: Claude
 * Cowork and ChatGPT), for all platforms or one (the All / Claude / OpenAI switch). AI-judged, from the outcomes the judge
 * writes on prompt rows (lib/pulse/reply-outcomes.ts). One person's missed
 * answers come with the reason and the judge's note; the prompt text only for
 * whoever may read it (the caller decides).
 */
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { getConfigValue } from '@/lib/config';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { missReasonLabel, MISSED_OUTCOMES, REPLY_OUTCOMES, toolName, type OutcomeSurface, type ReplyOutcome } from '@/lib/pulse/reply-outcomes-prompt';

/** A session is judged once nothing has arrived in it for this long. */
export const QUIET_S = 2 * 60 * 60;
/** Claude Code's own notes about finished helpers, stored as prompts before 1.8.0 (lib/otel/claude-notes.ts). */
export const NOT_A_NOTE = sql`COALESCE(m.content_full, m.content_preview, '') NOT LIKE '<task-notification>%'`;

/** Shares show from this many judged answers; fewer and only the count is given. */
export const MIN_ANSWERS_FOR_RATES = 20;
/** A person's missed answers listed on their page. */
export const MAX_MISSES = 15;

export interface ReplyOutcomes {
  surface: OutcomeSurface;
  answers: number;
  byOutcome: Record<ReplyOutcome, number>;
  missed: number;
  /** Why answers missed, most first. */
  reasons: Array<{ reason: string; label: string; count: number }>;
  /** Answers in the window that will get no reading: a finished session's last one, or one in a session already read. */
  notJudged: number;
  /**
   * Why there are no judged answers, null when there are some:
   *   no_replies  no reply opening is stored for these prompts, so there is nothing to judge
   *   one_prompt  replies are stored, but nobody asked anything after one, which is what is judged
   *   not_read    they were read and none could be judged
   *   switched_off  the sessions still to be read are ChatGPT's or Codex's, and an admin has switched judging them off
   *   waiting     a session has still to be read
   */
  none: 'no_replies' | 'one_prompt' | 'not_read' | 'switched_off' | 'waiting' | null;
}

export interface PersonMiss {
  /** The prompt row's id (opens the prompt in the Audit Log for whoever may read it). */
  id: string;
  at: number;
  times: number;
  reason: string;
  reasonLabel: string;
  note: string | null;
  gaveUp: boolean;
  /** The assistant it ran on (Claude Code, Claude Cowork, ChatGPT, Codex). */
  tool: string;
  /** The request, cleaned; null when the reader may not see prompt text (the caller blanks it). */
  prompt: string | null;
  userId: string;
}

function people(userIds: string[] | undefined, col = sql`user_id`) {
  return userIds ? sql`AND ${col} IN (${sql.join(userIds.map(u => sql`${u}`), sql`, `)})` : sql``;
}

export type OutcomeVendor = 'all' | 'claude' | 'openai';
const OPENAI_SOURCES = sql`('chatgpt_chat', 'chatgpt_work', 'codex')`;
/** Pure-ish: the platform filter on a source column. Exported for the targets reader. */
export function vendorFilter(vendor: OutcomeVendor | undefined, col = sql`source`) {
  if (vendor === 'claude') return sql`AND COALESCE(${col}, '') NOT IN ${OPENAI_SOURCES}`;
  if (vendor === 'openai') return sql`AND ${col} IN ${OPENAI_SOURCES}`;
  return sql``;
}

export function emptyOutcomes(surface: OutcomeSurface): ReplyOutcomes {
  return {
    surface, answers: 0, missed: 0, reasons: [], notJudged: 0, none: 'no_replies',
    byOutcome: Object.fromEntries(REPLY_OUTCOMES.map(o => [o.name, 0])) as Record<ReplyOutcome, number>,
  };
}

export async function getReplyOutcomes(opts: { surface: OutcomeSurface; sinceS: number; userIds?: string[]; vendor?: OutcomeVendor; nowS?: number }): Promise<ReplyOutcomes> {
  const out = emptyOutcomes(opts.surface);
  if (opts.userIds && opts.userIds.length === 0) return out;
  const db = await getTypedClient();
  const rows = await rawAll<{ outcome: string; miss_reason: string | null; n: number | string }>(db, sql`
    SELECT reply_outcome AS outcome, miss_reason, COUNT(*) AS n
    FROM cowork_messages
    WHERE reply_outcome IS NOT NULL AND surface = ${opts.surface} AND occurred_at >= ${opts.sinceS} ${people(opts.userIds)} ${vendorFilter(opts.vendor)}
    GROUP BY reply_outcome, miss_reason
  `);
  const reasons = new Map<string, number>();
  for (const r of rows) {
    const n = Number(r.n);
    if (!(r.outcome in out.byOutcome)) continue;
    out.byOutcome[r.outcome as ReplyOutcome] += n;
    out.answers += n;
    if (MISSED_OUTCOMES.has(r.outcome)) {
      out.missed += n;
      const reason = r.miss_reason || 'unclear';
      reasons.set(reason, (reasons.get(reason) ?? 0) + n);
    }
  }
  out.reasons = [...reasons.entries()]
    .map(([reason, count]) => ({ reason, label: missReasonLabel(reason), count }))
    .sort((a, b) => b.count - a.count);
  // The switches the judge follows (lib/pulse/reply-outcomes.ts).
  const openaiOff = (await getConfigValue(opts.surface === 'code' ? 'codeClassifyCodex' : 'pulseClassifyChatgpt')) === 'false';
  const unread = await rawAll<{ n: number | string; replies: number | string; followed: number | string; to_read: number | string; to_read_openai: number | string }>(db, sql`
    WITH p AS (
      SELECT m.session_id, m.occurred_at, m.reply_opening, m.reply_outcome, m.source,
             LEAD(m.id) OVER (PARTITION BY m.session_id ORDER BY m.occurred_at, m.seq) AS next_id
      FROM cowork_messages m
      WHERE m.surface = ${opts.surface} AND m.message_type IN ('code_user_message', 'cowork_user_message') AND m.product IS NULL
        AND m.occurred_at >= ${opts.sinceS} AND ${NOT_A_NOTE} ${people(opts.userIds, sql`m.user_id`)} ${vendorFilter(opts.vendor, sql`m.source`)}
    )
    SELECT COUNT(*) FILTER (WHERE p.reply_outcome IS NULL
             AND (r.last_at >= p.occurred_at OR (p.next_id IS NULL AND p.occurred_at < ${(opts.nowS ?? Math.floor(Date.now() / 1000)) - QUIET_S}))) AS n,
           COUNT(*) AS replies, COUNT(p.next_id) AS followed,
           COUNT(p.next_id) FILTER (WHERE r.last_at IS NULL OR r.last_at < p.occurred_at) AS to_read,
           COUNT(p.next_id) FILTER (WHERE (r.last_at IS NULL OR r.last_at < p.occurred_at) AND p.source IN ${OPENAI_SOURCES}) AS to_read_openai
    FROM p LEFT JOIN reply_outcome_sessions r ON r.session_id = p.session_id
    WHERE p.reply_opening IS NOT NULL
  `);
  const u = unread[0];
  out.notJudged = Number(u?.n ?? 0);
  out.none = out.answers > 0 ? null
    : Number(u?.replies ?? 0) === 0 ? 'no_replies'
      : Number(u?.followed ?? 0) === 0 ? 'one_prompt'
        : Number(u?.to_read ?? 0) === 0 ? 'not_read'
          : openaiOff && Number(u?.to_read) === Number(u?.to_read_openai) ? 'switched_off' : 'waiting';
  return out;
}

interface MissRow { id: string; occurred_at: number | string; reply_outcome: string; miss_reason: string | null; miss_note: string | null; text: string | null; user_id: string; surface: string; source: string | null }

/** Pure: the same request missed for the same reason becomes one row with a count, newest first. Exported for tests. */
export function groupMisses(rows: Array<MissRow & { cleaned: string }>): PersonMiss[] {
  const groups = new Map<string, PersonMiss>();
  for (const r of [...rows].sort((a, b) => Number(b.occurred_at) - Number(a.occurred_at))) {
    const reason = r.miss_reason || 'unclear';
    const asked = r.cleaned.replace(/\s+/g, ' ').trim().toLowerCase();
    const key = asked ? `${reason}|${r.source ?? ''}|${asked}` : r.id;
    const g = groups.get(key);
    if (g) { g.times++; continue; }
    groups.set(key, {
      id: r.id, at: Number(r.occurred_at), times: 1, reason, reasonLabel: missReasonLabel(reason),
      note: r.miss_note, gaveUp: r.reply_outcome === 'gave_up', prompt: r.cleaned || null, userId: r.user_id,
      tool: toolName(r.surface === 'cowork' ? 'cowork' : 'code', r.source),
    });
  }
  return [...groups.values()];
}

/** One person's missed answers in the window, newest first, at most MAX_MISSES. Prompt text is included: the caller blanks it for readers who may not see it. */
export async function getPersonMisses(opts: { surface: OutcomeSurface; sinceS: number; userIds: string[]; vendor?: OutcomeVendor }): Promise<PersonMiss[]> {
  if (opts.userIds.length === 0) return [];
  const { cleanPromptText } = await import('@/lib/usecases/prompt-text');
  const db = await getTypedClient();
  const rows = await rawAll<MissRow>(db, sql`
    SELECT id, occurred_at, reply_outcome, miss_reason, miss_note, COALESCE(content_full, content_preview) AS text, user_id, surface, source
    FROM cowork_messages
    WHERE reply_outcome IN ('after_correction', 'gave_up') AND surface = ${opts.surface} AND occurred_at >= ${opts.sinceS} ${people(opts.userIds)} ${vendorFilter(opts.vendor)}
    ORDER BY occurred_at DESC
    LIMIT 200
  `);
  return groupMisses(rows.map(r => ({ ...r, cleaned: r.text === STRIPPED_MARKER ? '' : cleanPromptText(r.text).slice(0, 300) }))).slice(0, MAX_MISSES);
}
