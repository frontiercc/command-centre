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
import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'drizzle-orm';
import { createAnthropicClient, LONG_AI_CALL_TIMEOUT_MS } from '@/lib/anthropic/client';
import { extractText } from '@/lib/anthropic/constants';
import { getClaudeCredential } from '@/lib/anthropic/credential';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { thinkingOff } from '@/lib/anthropic/thinking';
import { getConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { rawAll, rawRun } from '@/lib/db/raw';
import { BULK_CALL_OPTIONS, errorText, inTurn, isRefusal, READERS, runBulkCalls } from '@/lib/anthropic/bulk-calls';
import { cleanPromptText } from '@/lib/usecases/prompt-text';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { NOT_A_NOTE, QUIET_S } from '@/lib/pulse/reply-outcomes-summary';
import {
  buildOutcomeSessionText, buildOutcomeSystemMessage, OUTCOME_SCHEMA, outcomeTurnNumbers, parseOutcomeReply, toolName,
  type OutcomeSurface, type OutcomeTurn, type TurnOutcome,
} from '@/lib/pulse/reply-outcomes-prompt';

/** Only sessions whose last prompt is this recent are judged. */
export const WINDOW_S = 30 * 86_400;
/** Sessions read together: their prompts are loaded, judged and saved before the next ones. */
export const SESSIONS_AT_A_TIME = 200;
/** The most sessions one run takes. More are waiting when it takes them all, and the next run starts at once. */
export const MAX_SESSIONS_PER_RUN = 5000;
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

export interface ReplyOutcomeRun { sessions: number; judged: number; failed: number; answers: number; /** Sessions are still waiting: the run was out of time, or full. */ more: boolean; apiError?: string }

/** Sessions waiting to be judged: quiet, two or more prompts, a reply opening, not judged at their latest prompt. */
export async function findOutcomeCandidates(nowS: number, limit = MAX_SESSIONS_PER_RUN): Promise<Candidate[]> {
  const db = await getTypedClient();
  const rows = await rawAll<{ session_id: string; surface: string; source: string; user_id: string | null; turns: number | string; last_at: number | string }>(db, sql`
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
  `);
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

/** The sessions' prompts, leaving out platforms and pages an admin has switched off. */
async function loadTurns(sessionIds: string[]): Promise<Map<string, TurnRow[]>> {
  const out = new Map<string, TurnRow[]>();
  if (sessionIds.length === 0) return out;
  const db = await getTypedClient();
  const rows = await rawAll<TurnRow>(db, sql`
    SELECT m.id, m.session_id, m.content_full, m.content_preview, m.reply_opening, m.reply_has_code
    FROM cowork_messages m
    WHERE ${promptsWhere(await platformSwitches())} AND m.session_id IN (${sql.join(sessionIds.map(id => sql`${id}`), sql`, `)})
    ORDER BY m.session_id, m.occurred_at, m.seq
  `);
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

/** One run: every waiting session, newest first, until none is left or mayContinue says no. */
export async function runReplyOutcomeJob(nowS = Math.floor(Date.now() / 1000), mayContinue: () => boolean = () => true): Promise<ReplyOutcomeRun> {
  const result: ReplyOutcomeRun = { sessions: 0, judged: 0, failed: 0, answers: 0, more: false };
  if ((await getConfigValue('replyOutcomesEnabled')) === 'false') return result;
  const apiKey = await getClaudeCredential();
  if (!apiKey) return result;

  const candidates = await findOutcomeCandidates(nowS);
  if (candidates.length === 0) return result;
  const model = await getCoreAiModel();
  const off = thinkingOff(model);
  const client = createAnthropicClient(apiKey, { timeoutMs: LONG_AI_CALL_TIMEOUT_MS });
  const system = buildOutcomeSystemMessage();
  const db = await getTypedClient();
  const ask = (sessions: string[]) => client.messages.create({
    model, max_tokens: MAX_TOKENS, system, messages: [{ role: 'user', content: `Judge these ${sessions.length} sessions:\n\n${sessions.join('\n\n---\n\n')}` }],
    output_config: { format: { type: 'json_schema', schema: OUTCOME_SCHEMA }, ...(off.effort ? { effort: off.effort } : {}) },
    ...(off.thinking ? { thinking: off.thinking } : {}),
  }, BULK_CALL_OPTIONS);

  let switchedOff = false;
  /** False once the run is out of time, or an admin has switched the checks off: nothing more is sent. */
  const goOn = async () => {
    if (switchedOff || !mayContinue()) return false;
    if ((await getConfigValue('replyOutcomesEnabled')) === 'false') switchedOff = true;
    return !switchedOff;
  };

  for (let from = 0; from < candidates.length && !result.apiError; from += SESSIONS_AT_A_TIME) {
    if (!(await goOn())) { result.more = !switchedOff; return result; }
    await judgeSessions(candidates.slice(from, from + SESSIONS_AT_A_TIME), { db, ask, model, nowS, goOn, result });
  }
  result.more = !result.apiError && !switchedOff && (candidates.length === MAX_SESSIONS_PER_RUN || !mayContinue());
  return result;
}

interface JudgeContext {
  db: Awaited<ReturnType<typeof getTypedClient>>;
  /** One call: the sessions' texts in, Claude's reply out. */
  ask: (sessions: string[]) => Promise<Anthropic.Message>;
  model: string;
  nowS: number;
  goOn: () => Promise<boolean>;
  result: ReplyOutcomeRun;
}

/** Reads these sessions, saves how each answer landed, and adds them to the run's result. */
async function judgeSessions(these: Candidate[], { db, ask, model, nowS, goOn, result }: JudgeContext): Promise<void> {
  const turnsBySession = await loadTurns(these.map(c => c.session_id));
  const items = these
    .map(c => ({ c, rows: turnsBySession.get(c.session_id) ?? [] }))
    .filter(x => x.rows.length >= 2)
    .map(x => {
      const turns = toTurns(x.rows);
      return { ...x, numbers: outcomeTurnNumbers(turns).filter(n => x.rows[n - 1].content_preview !== STRIPPED_MARKER), text: buildOutcomeSessionText(x.c.session_id, toolName(x.c.surface, x.c.source), turns) };
    });
  type Item = typeof items[number];

  /** Nothing is stored about someone erased while Claude was reading. */
  const stillThere = (c: Candidate) => sql`EXISTS (SELECT 1 FROM cowork_messages WHERE session_id = ${c.session_id})`;

  const recordFailure = async (c: Candidate, turns: number) => {
    await rawRun(db, sql`
      INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
      SELECT ${c.session_id}, ${c.surface}, ${c.source}, ${c.user_id}, ${c.last_at}::bigint, ${turns}::int, 0, 'failed', 1, ${model}, ${nowS}::bigint WHERE ${stillThere(c)}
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
      // Only the turns read this time: a very long session's middle keeps what an earlier read found.
      for (const n of b.numbers) {
        const t = byN.get(n);
        if (!t) continue; // left out of this reply: an earlier reading stands
        await rawRun(tx, sql`
          UPDATE cowork_messages SET reply_outcome = ${t.outcome}, miss_reason = ${t.reason}, miss_note = ${t.note}
          WHERE id = ${b.rows[n - 1].id}`);
      }
      await rawRun(tx, sql`
        INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
        SELECT ${b.c.session_id}, ${b.c.surface}, ${b.c.source}, ${b.c.user_id}, ${b.c.last_at}::bigint, ${b.rows.length}::int, ${turns.length}::int, 'judged', 0, ${model}, ${nowS}::bigint WHERE ${stillThere(b.c)}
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

  /** The outcomes in a reply, or undefined when it was cut off or is not readable. */
  const read = (res: Anthropic.Message): unknown => {
    if (res.stop_reason === 'max_tokens') return undefined;
    try { return JSON.parse(extractText(res)); } catch { return undefined; }
  };
  const recordReply = async (batch: Item[], reply: unknown) => {
    result.sessions += batch.length;
    const parsed = parseOutcomeReply(reply, new Map(batch.map(b => [b.c.session_id, b.numbers])));
    for (const b of batch) {
      const turns = parsed.get(b.c.session_id);
      if (!turns || turns.length === 0) await recordFailure(b.c, b.rows.length);
      else await recordJudged(b, turns);
    }
  };

  // First, every batch, several calls at once. What was refused or unreadable is kept for below.
  let again: Item[] = [];
  let answered: Item | undefined; // a session Claude has read, to tell a bad session from a bad key
  const readAll = async (batches: Item[][]): Promise<Item[][]> => {
    again = [];
    const run = await runBulkCalls(READERS, inTurn(batches), batch => ask(batch.map(b => b.text)), async (batch, res) => {
      const reply = read(res);
      if (reply === undefined) { again.push(...batch); return; }
      answered ??= batch[0];
      await recordReply(batch, reply);
    }, { mayContinue: goOn });
    for (const f of run.failures) {
      if (isRefusal(f.error)) again.push(...f.batch);
      // A model-call error stops the run and counts no attempt: the next run tries again.
      else result.apiError = errorText(f.error);
    }
    return run.unsent;
  };

  // Then what was refused or unreadable, one session at a time, so one bad session costs only
  // itself. A refusal counts as that session's failed attempt once a later call works. After a long
  // run of refusals a session already answered is asked again: if that is refused too, it is the
  // key, the model or the credit, so the run stops and counts none of them.
  let refused: Item[] = []; // in a row
  let lastRefusal = '';
  const chargeRefused = async () => { for (const b of refused) { result.sessions++; await recordFailure(b.c, b.rows.length); } refused = []; };
  const stillAnswers = async () => {
    if (!answered) return false;
    const { text } = answered;
    try { await READERS.withPlace(() => ask([text])); return true; } catch { return false; }
  };
  const readAgainOneByOne = async () => {
    for (const item of again) {
      if (!(await goOn())) return; // nothing more is sent, and nobody is charged
      let reply: unknown;
      try {
        const res = await READERS.withPlace(() => ask([item.text]));
        await chargeRefused();
        reply = read(res);
      } catch (err) {
        if (!isRefusal(err)) { result.apiError = errorText(err); return; }
        lastRefusal = errorText(err);
        refused.push(item);
        if (refused.length < BATCH_SESSIONS) continue;
        if (!(await goOn())) return;
        if (!(await stillAnswers())) { result.apiError = lastRefusal; return; }
        await chargeRefused();
        continue;
      }
      if (reply === undefined) {
        result.sessions++;
        await recordFailure(item.c, item.rows.length);
      } else {
        answered ??= item;
        await recordReply([item], reply);
      }
    }
    if (refused.length === 0 || !(await goOn())) return;
    if (await stillAnswers()) await chargeRefused();
    else result.apiError = lastRefusal;
  };

  // A few quick refusals stop a round even when other calls are then answered, so go round until all are read.
  let left = batchSessions(items.filter(x => x.numbers.length > 0));
  while (left.length > 0 && await goOn()) {
    left = await readAll(left);
    if (result.apiError) return;
    await readAgainOneByOne();
    if (result.apiError) return;
  }
}
