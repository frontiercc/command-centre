// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * How the AI's answers landed: the hourly judge (scheduler job
 * reply_outcomes). Reads finished Claude Code, Claude Cowork, ChatGPT and
 * Codex sessions that carry at least one reply opening (lib/otel/*-receiver.ts,
 * lib/compliance/session-sync.ts, lib/openai/sync.ts) and asks Claude, for each
 * answer, whether it landed first time, after a correction, by asking back, or
 * was given up, and why when it missed (lib/pulse/reply-outcomes-prompt.ts).
 * The result is written on the prompt row (cowork_messages.reply_outcome /
 * miss_reason / miss_note).
 *
 * A session is judged once it has been quiet for QUIET_S, and again when it
 * has new prompts. Claude in Office and Google rows are never read: they carry
 * no reply. ChatGPT sessions follow Admin → Work Pulse "Classify ChatGPT
 * prompts" and Codex sessions Admin → Developer Pulse "Classify Codex
 * sessions": off, they are not sent. Admin switch: replyOutcomesEnabled
 * (default on), read again before every call; Developer Pulse or Work Pulse
 * switched off leaves its sessions out; the model is the Core AI model.
 */
import { sql } from 'drizzle-orm';
import { createAnthropicClient, LONG_AI_CALL_TIMEOUT_MS } from '@/lib/anthropic/client';
import { extractText } from '@/lib/anthropic/constants';
import { getClaudeCredential } from '@/lib/anthropic/credential';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { thinkingOff } from '@/lib/anthropic/thinking';
import { getConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { queueAiCall } from '@/lib/ingestion/scheduler';
import { cleanPromptText } from '@/lib/usecases/prompt-text';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { NOT_A_NOTE, QUIET_S } from '@/lib/pulse/reply-outcomes-summary';
import {
  buildOutcomeSessionText, buildOutcomeSystemMessage, OUTCOME_SCHEMA, outcomeTurnNumbers, parseOutcomeReply, toolName,
  type OutcomeSurface, type OutcomeTurn, type TurnOutcome,
} from '@/lib/pulse/reply-outcomes-prompt';

/** Only sessions whose last prompt is this recent are judged. */
export const WINDOW_S = 30 * 86_400;
/** Sessions judged per run (hourly). */
export const MAX_SESSIONS_PER_RUN = 200;
/** Sessions sent to Claude in one call, and the most text one call carries. */
export const BATCH_SESSIONS = 8;
export const BATCH_CHARS = 60_000;
/** A session that could not be read this many times is left alone until it has new prompts. */
export const MAX_ATTEMPTS = 3;
const MAX_TOKENS = 16_000;

/** The prompt rows the judge reads: a person's own prompts, never Claude in Office or Google; ChatGPT and Codex while their switches are on. */
function promptsWhere(opts: { chatgpt: boolean; codex: boolean; surfaces: OutcomeSurface[] }) {
  const left = [...(opts.chatgpt ? [] : ['chatgpt_chat', 'chatgpt_work']), ...(opts.codex ? [] : ['codex'])];
  return sql`
  m.message_type IN ('code_user_message', 'cowork_user_message')
  AND ${opts.surfaces.length ? sql`m.surface IN (${sql.join(opts.surfaces.map(x => sql`${x}`), sql`, `)})` : sql`FALSE`}
  AND m.product IS NULL
  AND m.session_id <> ''
  AND ${NOT_A_NOTE}
  ${left.length ? sql`AND m.source NOT IN (${sql.join(left.map(x => sql`${x}`), sql`, `)})` : sql``}`;
}

/** What an admin lets the judge read. A page that is switched off shows no figures, so nothing is sent for it. */
async function platformSwitches(): Promise<{ chatgpt: boolean; codex: boolean; surfaces: OutcomeSurface[] }> {
  const surfaces: OutcomeSurface[] = [];
  if ((await getConfigValue('codePulseEnabled')) !== 'false') surfaces.push('code');
  if ((await getConfigValue('pulseEnabled')) !== 'false') surfaces.push('cowork');
  return {
    surfaces,
    chatgpt: (await getConfigValue('pulseClassifyChatgpt')) !== 'false',
    codex: (await getConfigValue('codeClassifyCodex')) !== 'false',
  };
}

interface Candidate { session_id: string; surface: OutcomeSurface; source: string; user_id: string | null; turns: number; last_at: number }
interface TurnRow { id: string; session_id: string; content_full: string | null; content_preview: string | null; reply_opening: string | null; reply_has_code: number | null }
type Raw = { execute: (q: unknown) => Promise<{ rows: unknown[] }> };

export interface ReplyOutcomeRun { sessions: number; judged: number; failed: number; answers: number; apiError?: string }

/** Sessions waiting to be judged: quiet, two or more prompts, a reply opening, not judged at their latest prompt. */
export async function findOutcomeCandidates(nowS: number, limit = MAX_SESSIONS_PER_RUN): Promise<Candidate[]> {
  const db = (await getTypedClient()) as unknown as Raw;
  const rows = (await db.execute(sql`
    WITH s AS (
      SELECT m.session_id, MIN(m.surface) AS surface, MIN(m.source) AS source, MAX(m.user_id) AS user_id,
             COUNT(*) AS turns, MAX(m.occurred_at) AS last_at, COUNT(m.reply_opening) AS replies
      FROM cowork_messages m
      WHERE ${promptsWhere(await platformSwitches())} AND m.occurred_at >= ${nowS - WINDOW_S}
      GROUP BY m.session_id
    )
    SELECT s.session_id, s.surface, s.source, s.user_id, s.turns, s.last_at
    FROM s LEFT JOIN reply_outcome_sessions r ON r.session_id = s.session_id
    WHERE s.turns >= 2 AND s.replies >= 1 AND s.last_at < ${nowS - QUIET_S}
      AND (r.session_id IS NULL OR r.last_at < s.last_at OR r.turns < s.turns OR (r.status = 'failed' AND r.attempts < ${MAX_ATTEMPTS}))
    ORDER BY s.last_at DESC
    LIMIT ${limit}
  `)).rows as Array<{ session_id: string; surface: string; source: string; user_id: string | null; turns: number | string; last_at: number | string }>;
  return rows.map(r => ({
    session_id: r.session_id,
    surface: r.surface === 'cowork' ? 'cowork' : 'code',
    source: r.source,
    user_id: r.user_id,
    turns: Number(r.turns),
    last_at: Number(r.last_at),
  }));
}

/** How many sessions are waiting (Admin → Work Pulse). */
export async function outcomeQueueDepth(nowS = Math.floor(Date.now() / 1000)): Promise<number> {
  return (await findOutcomeCandidates(nowS, 100_000)).length;
}

async function loadTurns(sessionIds: string[]): Promise<Map<string, TurnRow[]>> {
  const out = new Map<string, TurnRow[]>();
  if (sessionIds.length === 0) return out;
  const db = (await getTypedClient()) as unknown as Raw;
  const rows = (await db.execute(sql`
    SELECT m.id, m.session_id, m.content_full, m.content_preview, m.reply_opening, m.reply_has_code
    FROM cowork_messages m
    WHERE ${promptsWhere({ chatgpt: true, codex: true, surfaces: ['code', 'cowork'] })} AND m.session_id IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})
    ORDER BY m.session_id, m.occurred_at, m.seq
  `)).rows as TurnRow[];
  for (const r of rows) {
    const list = out.get(r.session_id) ?? [];
    list.push(r);
    out.set(r.session_id, list);
  }
  return out;
}

function toTurns(rows: TurnRow[]): OutcomeTurn[] {
  return rows.map(r => ({
    // Text retention has removed says nothing.
    prompt: r.content_preview === STRIPPED_MARKER || r.content_full === STRIPPED_MARKER ? '' : cleanPromptText(r.content_full ?? r.content_preview),
    replyOpening: r.reply_opening,
    replyHasCode: Number(r.reply_has_code) === 1,
  }));
}

/** Pure: sessions grouped into calls of at most BATCH_SESSIONS and about BATCH_CHARS of text. Exported for tests. */
export function batchSessions<T extends { text: string }>(items: T[]): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let chars = 0;
  for (const it of items) {
    if (cur.length && (cur.length >= BATCH_SESSIONS || chars + it.text.length > BATCH_CHARS)) {
      out.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(it);
    chars += it.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

export async function runReplyOutcomeJob(nowS = Math.floor(Date.now() / 1000)): Promise<ReplyOutcomeRun> {
  const result: ReplyOutcomeRun = { sessions: 0, judged: 0, failed: 0, answers: 0 };
  if ((await getConfigValue('replyOutcomesEnabled')) === 'false') return result;
  const apiKey = await getClaudeCredential();
  if (!apiKey) return result;

  const candidates = await findOutcomeCandidates(nowS);
  if (candidates.length === 0) return result;
  const turnsBySession = await loadTurns(candidates.map(c => c.session_id));
  const model = await getCoreAiModel();
  const off = thinkingOff(model);
  const client = createAnthropicClient(apiKey, { timeoutMs: LONG_AI_CALL_TIMEOUT_MS });
  const system = buildOutcomeSystemMessage();
  const db = await getTypedClient();
  const raw = db as unknown as Raw;

  const items = candidates
    .map(c => ({ c, rows: turnsBySession.get(c.session_id) ?? [] }))
    .filter(x => x.rows.length >= 2)
    .map(x => {
      const turns = toTurns(x.rows);
      return { ...x, numbers: outcomeTurnNumbers(turns).filter(n => x.rows[n - 1].content_preview !== STRIPPED_MARKER), text: buildOutcomeSessionText(x.c.session_id, toolName(x.c.surface, x.c.source), turns) };
    });
  type Item = typeof items[number];

  const recordFailure = async (c: Candidate, turns: number) => {
    await raw.execute(sql`
      INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
      VALUES (${c.session_id}, ${c.surface}, ${c.source}, ${c.user_id}, ${c.last_at}, ${turns}, 0, 'failed', 1, ${model}, ${nowS})
      ON CONFLICT (session_id) DO UPDATE SET
        attempts = CASE WHEN reply_outcome_sessions.last_at < EXCLUDED.last_at THEN 1 ELSE reply_outcome_sessions.attempts + 1 END,
        status = CASE WHEN reply_outcome_sessions.status = 'judged' AND reply_outcome_sessions.last_at >= EXCLUDED.last_at THEN 'judged' ELSE 'failed' END,
        last_at = GREATEST(reply_outcome_sessions.last_at, EXCLUDED.last_at),
        turns = EXCLUDED.turns, model = EXCLUDED.model, judged_at = EXCLUDED.judged_at`);
    result.failed++;
  };

  /** Writes one session's outcomes over those of the same turns, and marks it read. */
  const recordJudged = async (b: Item, turns: TurnOutcome[]) => {
    const byN = new Map(turns.map(t => [t.n, t]));
    await db.transaction(async tx => {
      const txr = tx as unknown as Raw;
      // Only the turns read this time: a very long session's middle keeps what an earlier read found.
      for (const n of b.numbers) {
        const t = byN.get(n);
        if (!t) continue; // left out of this reply: an earlier reading stands
        await txr.execute(sql`
          UPDATE cowork_messages SET reply_outcome = ${t.outcome}, miss_reason = ${t.reason}, miss_note = ${t.note}
          WHERE id = ${b.rows[n - 1].id}`);
      }
      await txr.execute(sql`
        INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
        VALUES (${b.c.session_id}, ${b.c.surface}, ${b.c.source}, ${b.c.user_id}, ${b.c.last_at}, ${b.rows.length}, ${turns.length}, 'judged', 0, ${model}, ${nowS})
        ON CONFLICT (session_id) DO UPDATE SET
          surface = EXCLUDED.surface, source = EXCLUDED.source, user_id = EXCLUDED.user_id, last_at = EXCLUDED.last_at, turns = EXCLUDED.turns,
          judged = EXCLUDED.judged, status = 'judged', attempts = 0, model = EXCLUDED.model, judged_at = EXCLUDED.judged_at`);
    });
    result.judged++;
    result.answers += turns.length;
  };

  // Nothing to judge from (every next prompt redacted or empty): marked read without a call.
  for (const b of items.filter(x => x.numbers.length === 0)) {
    await recordJudged(b, []);
    result.sessions++;
  }

  // A call Claude refuses or answers unreadably is tried again one session at a time, so one bad
  // session costs only itself. A refusal counts as that session's failed attempt once a later call
  // works: a long run of refusals is the key, the model or the credit, not the sessions, so the run
  // stops there and counts none of them, after trying the session at the far end of the queue.
  const queue = batchSessions(items.filter(x => x.numbers.length > 0));
  let refused: Item[] = []; // in a row
  let worked = false, triedFarEnd = false, lastRefusal = '';
  const chargeRefused = async () => { for (const b of refused) { result.sessions++; await recordFailure(b.c, b.rows.length); } refused = []; };
  while (queue.length > 0) {
    // Switched off part way through: nothing more is sent.
    if ((await getConfigValue('replyOutcomesEnabled')) === 'false') break;
    const batch = queue.shift()!;
    const user = `Judge these ${batch.length} sessions:\n\n${batch.map(b => b.text).join('\n\n---\n\n')}`;
    let reply: unknown;
    let unreadable = false;
    try {
      const res = await queueAiCall(() => client.messages.create({
        model, max_tokens: MAX_TOKENS, system, messages: [{ role: 'user', content: user }],
        output_config: { format: { type: 'json_schema', schema: OUTCOME_SCHEMA }, ...(off.effort ? { effort: off.effort } : {}) },
        ...(off.thinking ? { thinking: off.thinking } : {}),
      }));
      worked = true;
      await chargeRefused();
      if (res.stop_reason === 'max_tokens') unreadable = true;
      else reply = JSON.parse(extractText(res));
    } catch (err) {
      const status = (err as { status?: number } | null)?.status;
      if (status === 400 || status === 413) {
        lastRefusal = err instanceof Error ? err.message : String(err);
        if (batch.length > 1) { queue.unshift(...batch.map(b => [b])); continue; }
        refused.push(batch[0]);
        if (refused.length >= BATCH_SESSIONS) {
          const last = triedFarEnd ? undefined : queue.pop();
          if (!last) break;
          triedFarEnd = true;
          queue.unshift([last[last.length - 1]]);
          if (last.length > 1) queue.push(last.slice(0, -1));
        }
        continue;
      }
      if (!(err instanceof SyntaxError)) {
        // A model-call error stops the run and counts no attempt: the next run tries again.
        result.apiError = err instanceof Error ? err.message : String(err);
        break;
      }
      unreadable = true;
    }
    if (unreadable) {
      if (batch.length > 1) { queue.unshift(...batch.map(b => [b])); continue; }
      result.sessions++;
      await recordFailure(batch[0].c, batch[0].rows.length);
      continue;
    }
    result.sessions += batch.length;
    const parsed = parseOutcomeReply(reply, new Map(batch.map(b => [b.c.session_id, b.numbers])));
    for (const b of batch) {
      const turns = parsed.get(b.c.session_id);
      if (!turns || turns.length === 0) await recordFailure(b.c, b.rows.length);
      else await recordJudged(b, turns);
    }
  }
  // The odd one refused at the end of a run that worked is that session's own fault.
  if (worked && refused.length < 3) await chargeRefused();
  else if (refused.length > 0) result.apiError ??= lastRefusal;
  return result;
}
