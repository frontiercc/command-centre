// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Compliance API session sync: Claude Cowork (cloud and Desktop) and Claude
 * Code prompts, each with the opening of Claude's reply. Runs only when a
 * Compliance Access Key is set; OTel is unchanged and stays the source of
 * spend, tokens and tools wherever it is set up.
 *
 * Every prompt is stored once, beside OTel:
 *   - OTel already has the prompt with its words: nothing is written but the
 *     reply's opening.
 *   - OTel has the prompt as <REDACTED> (cloud Cowork sessions always are, and
 *     any client without prompt logging): the words are filled into OTel's row
 *     and checked for personal data and intent as if they had arrived with it.
 *   - OTel never saw the session: the prompt is inserted as a Compliance API
 *     row, with the names of the tools Claude used.
 * Where OTel is known to have reported the session, a Compliance API prompt that
 * matches no OTel prompt is dropped: OTel sends a prompt event only when a person
 * submits one, so from its first prompt on it decides what counts, and text
 * Claude's apps add (lib/compliance/session-turns.ts) stays out. A prompt from
 * before telemetry was on is inserted.
 *
 * Matching is by session, never by single prompts (matchTurns): one person can
 * have several sessions open at once, some of them on machines that send no
 * telemetry. A Claude Code transcript names its session, so that match is
 * certain. A Cowork one does not, so it is matched on times, words, tools and
 * the size of the session, and a prompt is dropped only on strong evidence: the
 * most that can go wrong is a prompt counted twice, not one lost. A session is read once it has been quiet for SETTLE_S, so OTel's
 * rows for it are in.
 */
import { specSignFromPrompt } from '@/lib/pulse/code/spec-steps';
import { storeSpecSigns } from '@/lib/pulse/code/spec-store';
import { and, asc, eq, gte, inArray, isNull, like, lte, or, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { detectPiiWithMatches, type PiiMatch } from '@/lib/pii/detect';
import { saveAlertCheck, startAlertChecks } from '@/lib/alerts/alert-checks';
import { detectIntent } from '@/lib/intent/detect';
import { getCustomCategories } from '@/lib/intent/custom';
import type { IntentMatch } from '@/lib/intent/types';
import { extractUploadedFilenames } from '@/lib/alerts/file-upload-alerts';
import { isBoardHiddenConnector } from '@/lib/library/built-in-connectors';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { CONTENT_FULL_CHARS, CONTENT_PREVIEW_CHARS } from '@/lib/otel/content-limits';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { noteFirstTelemetry } from '@/lib/setup/first-telemetry';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';
import { dropEmptySession, sameWords } from '@/lib/otel/compliance-link';
import { badRecordReason, syncErrorText } from '@/lib/db/bad-record';
import { extractSyncSources, stripSyncSources } from '@/lib/otel/cowork-receiver';
import { resolveUserByEmail } from './chat-sync';
import { getSessionMessages, listSessions, ComplianceApiError, type ComplianceSession, type ComplianceSessionMessage, type SessionFamily } from './client';
import { buildTurns, claudeCodeSessionIdHint, connectorOf, type ReplySummary, type SessionTurn } from './session-turns';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;
type Surface = 'cowork' | 'code';

/** The product surfaces read from each list, and where their prompts are stored. Office add-ins, Claude Tag and the rest are skipped. */
export const SESSION_SURFACES: Record<SessionFamily, Record<string, Surface>> = {
  remote: { cowork_remote: 'cowork' },
  local: { cowork: 'cowork', claude_code: 'code' },
};

/** Each list's position: sessions active at or after this time are read. */
export const SESSION_CURSOR_KEY: Record<SessionFamily, 'complianceSessionRemoteCursor' | 'complianceSessionLocalCursor'> = {
  remote: 'complianceSessionRemoteCursor',
  local: 'complianceSessionLocalCursor',
};

/** A session is read once it has had no activity for this long, so OTel's rows for it are in. */
export const SETTLE_S = 300;
/** An OTel prompt and a Compliance API prompt this close in time can be the same prompt. */
export const MATCH_WINDOW_S = 120;
/** How far back each run looks before the time the last complete run started. */
const CURSOR_OVERLAP_S = 600;
/** The remote list's first page must start within the last 30 days. */
const REMOTE_MAX_LOOKBACK_S = 29 * 86400;

const PROMPT_TYPE: Record<Surface, string> = { cowork: 'cowork_user_message', code: 'code_user_message' };

export interface SessionSyncResult {
  sessionsRead: number;
  /** Prompts inserted from the Compliance API (sessions OTel never saw). */
  prompts: number;
  /** OTel prompts whose missing words were filled in. */
  filled: number;
  /** Prompts given the opening of Claude's reply. */
  replies: number;
  excluded: number;
  errors: string[];
}

export interface OtelPromptRow {
  id: string;
  session_id: string;
  occurred_at: number;
  /** When the hub received it: the hub's clock, not the sender's. */
  ingested_at?: number | null;
  content_full: string | null;
  content_preview: string | null;
  compliance_message_id: string | null;
  reply_opening: string | null;
}

/** OTel stored no words for this prompt (and retention has not removed them). */
export function hasNoWords(row: Pick<OtelPromptRow, 'content_full' | 'content_preview'>): boolean {
  if (row.content_preview === STRIPPED_MARKER) return false;
  const text = (row.content_full ?? row.content_preview ?? '').trim();
  return text === '' || text === '<REDACTED>';
}

/** Two clocks reading the same prompts differ by a steady amount; two unrelated sessions do not. */
const STEADY_S = 15;
/** One prompt on its own is the same prompt only this close in time: without its words, and with them. */
const ALONE_S = 5;
const ALONE_WITH_WORDS_S = 30;

interface Pair { turn: SessionTurn; row: OtelPromptRow; linked: boolean; words: boolean }
const at = (row: OtelPromptRow) => Number(row.occurred_at);

/**
 * The best way to pair a transcript's prompts with one OTel session's, both in
 * order, so pairs never cross. A pair needs times within MATCH_WINDOW_S of each
 * other, after `offset` (the difference between the two clocks), and, when OTel
 * has the words, the same words. As many pairs as possible, then those with
 * matching words, then the smallest time gaps.
 */
function pairInOrder(turns: SessionTurn[], rows: OtelPromptRow[], offset = 0): Pair[] {
  const linkedTurns = new Set(rows.map(r => r.compliance_message_id).filter(Boolean));
  const weigh = (turn: SessionTurn, row: OtelPromptRow): { score: number; linked: boolean; words: boolean } | null => {
    // Paired on an earlier read of the session: that pair stands.
    if (row.compliance_message_id === turn.messageId) return { score: 1e6, linked: true, words: false };
    if (row.compliance_message_id || linkedTurns.has(turn.messageId)) return null;
    const gap = Math.abs(at(row) - offset - turn.occurredAt);
    if (gap > MATCH_WINDOW_S) return null;
    if (row.content_preview === STRIPPED_MARKER || hasNoWords(row)) return { score: 1000 - gap, linked: false, words: false };
    return sameWords(row.content_full ?? row.content_preview ?? '', turn.text) ? { score: 1500 - gap, linked: false, words: true } : null;
  };
  const best: number[][] = Array.from({ length: turns.length + 1 }, () => new Array<number>(rows.length + 1).fill(0));
  for (let t = turns.length - 1; t >= 0; t--) {
    for (let r = rows.length - 1; r >= 0; r--) {
      const w = weigh(turns[t], rows[r]);
      best[t][r] = Math.max(best[t + 1][r], best[t][r + 1], w ? w.score + best[t + 1][r + 1] : 0);
    }
  }
  const out: Pair[] = [];
  for (let t = 0, r = 0; t < turns.length && r < rows.length;) {
    const w = weigh(turns[t], rows[r]);
    if (w && best[t][r] === w.score + best[t + 1][r + 1]) { out.push({ turn: turns[t], row: rows[r], linked: w.linked, words: w.words }); t++; r++; }
    else if (best[t][r] === best[t + 1][r]) t++;
    else r++;
  }
  return out;
}

const middle = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

export interface TurnMatches {
  /** The OTel prompt for each Compliance API prompt that has one, by message id. */
  byTurn: Map<string, OtelPromptRow>;
  /** OTel's prompts in the sessions known to be this one, by the transcript's clock: where telemetry was reporting it. `other`: it holds another transcript's prompt. */
  covered: Array<{ session_id: string; at: number; other: boolean }>;
}

/** What else is known of an OTel session: how many prompts it has at any time, and the tools used in it. */
export interface SessionFacts { prompts: number; tools: ReadonlySet<string> }

/** Telemetry can start this long after the first prompt (a cloud session starting up), but not before it by more than STEADY_S. */
const inTime = (gap: number) => gap >= -STEADY_S && gap <= MATCH_WINDOW_S;
const ownTools = (names: Iterable<string>) => new Set([...names].filter(n => /^[A-Z][A-Za-z]+$/.test(n)));
/** Both used several of Claude's own tools and not one the same: not the same session. */
function differentTools(turns: SessionTurn[], sent: ReadonlySet<string> | undefined): boolean {
  const a = ownTools(turns.flatMap(t => t.tools.map(x => x.name))), b = ownTools(sent ?? []);
  return a.size >= 2 && b.size >= 2 && ![...a].some(n => b.has(n));
}

/**
 * How alike a transcript and an OTel session are beyond their times, which say little when someone
 * starts several sessions at once: the prompts paired, the share of the transcript's tools OTel saw
 * too, and a little for prompts lining up steadily. OTel prompts and tools over and above the
 * transcript's count slightly against it, however many: a session can have gone on for weeks.
 */
function likeness(turns: SessionTurn[], pairs: number, facts: SessionFacts | undefined, sent: number, sure: boolean): number {
  const a = ownTools(turns.flatMap(t => t.tools.map(x => x.name))), b = ownTools(facts?.tools ?? []);
  const shared = a.size === 0 ? (b.size === 0 ? 1 : 0.5) : [...a].filter(n => b.has(n)).length / a.size;
  const over = Math.max(facts?.prompts ?? 0, sent) - pairs;
  return pairs + 2 * shared + (sure ? 0.5 : 0) - Math.min(over, 2) / 2 - (b.size > a.size ? 0.25 : 0);
}

/**
 * How far out the computer's clock can be shown to be, when it is more than MATCH_WINDOW_S: the
 * time it put on its prompts against the time the hub received them, or against the transcript's
 * where a prompt's words are in both exactly once. With neither, the clock is taken to be right, so
 * prompts from before telemetry was on are never lined up with later ones. A prompt the hub received
 * around the time it claims was sent by a clock that was right, so its words prove nothing.
 */
function clockDifferences(turns: SessionTurn[], own: OtelPromptRow[]): number[] {
  const out = new Set<number>();
  const received = own.filter(r => !r.compliance_message_id && r.ingested_at != null).map(r => at(r) - Number(r.ingested_at));
  if (received.length > 0) out.add(middle(received));
  const once = <T,>(xs: T[], wordsOf: (x: T) => string) => {
    const seen = new Map<string, T | null>();
    for (const x of xs) { const w = wordsOf(x).replace(/\s+/g, ' ').trim(); if (w) seen.set(w, seen.has(w) ? null : x); }
    return seen;
  };
  const clockWasRight = (r: OtelPromptRow) => r.ingested_at != null && Math.abs(at(r) - Number(r.ingested_at)) <= MATCH_WINDOW_S;
  const sent = once(own.filter(r => !hasNoWords(r) && r.content_preview !== STRIPPED_MARKER && !clockWasRight(r)), r => r.content_full ?? r.content_preview ?? '');
  let found = 0;
  for (const [w, turn] of once(turns, t => t.text)) {
    const row = turn && sent.get(w);
    if (row && ++found <= 5) out.add(at(row) - turn.occurredAt);
  }
  return [...out].filter(o => Math.abs(o) > MATCH_WINDOW_S);
}

/**
 * Finds the OTel session a transcript is a copy of, and pairs their prompts.
 *
 * A Claude Code transcript names its session (`sessionHint`): that session, or
 * none. The computer's clock can be wrong, which is known, never guessed: see clockDifferences.
 *
 * A Cowork transcript does not. What is decided depends on the evidence:
 *   - `sure`: two or more prompts line up at a steady distance in time, and
 *     nearly all OTel sent in that time is among them. Only then does OTel also
 *     decide that a prompt it did not send was not typed by a person.
 *   - `linked`: some were paired on an earlier read. `whole`: every prompt of the
 *     transcript has a partner in a session of about the same size, though
 *     telemetry may have started late. `alone`: one prompt at all but the same time. The prompts are paired and nothing else is
 *     concluded, so a wrong pair costs no prompt: the other transcript's own
 *     prompt is stored when that transcript is read.
 * A conversation can go on under a second OTel session, so what is left is tried
 * again.
 */
export function matchTurns(turns: SessionTurn[], rows: OtelPromptRow[], sessionHint: string | null, facts: ReadonlyMap<string, SessionFacts> = new Map()): TurnMatches {
  const out: TurnMatches = { byTurn: new Map(), covered: [] };
  const ids = new Set(turns.map(t => t.messageId));
  const isOther = (r: OtelPromptRow) => !!r.compliance_message_id && !ids.has(r.compliance_message_id);
  const take = (pairs: Pair[]) => { for (const p of pairs) out.byTurn.set(p.turn.messageId, p.row); };
  const apart = (p: Pair) => at(p.row) - p.turn.occurredAt;
  const cover = (sent: OtelPromptRow[], offset: number) => out.covered.push(...sent.map(r => ({ session_id: r.session_id, at: at(r) - offset, other: isOther(r) })));

  if (sessionHint) {
    const own = rows.filter(r => r.session_id === sessionHint);
    if (own.length === 0) return out;
    const spread = (ps: Pair[], o: number) => ps.reduce((sum, p) => sum + Math.abs(apart(p) - o), 0);
    let pairs = pairInOrder(turns, own), used = 0;
    for (const o of clockDifferences(turns, own)) {
      const tried = pairInOrder(turns, own, o);
      if (tried.length > pairs.length || (tried.length === pairs.length && spread(tried, o) < spread(pairs, used))) { pairs = tried; used = o; }
    }
    take(pairs);
    cover(own, pairs.length > 0 ? middle(pairs.map(apart)) : 0);
    // Telemetry from before this transcript's first prompt says nothing about whether it was on during it.
    out.covered = out.covered.filter(r => r.at >= turns[0].occurredAt - MATCH_WINDOW_S);
    return out;
  }

  const bySession = new Map<string, OtelPromptRow[]>();
  for (const row of rows) bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row]);
  let left = turns;
  let known: number | null = null; // the steady difference already found
  while (left.length > 0 && bySession.size > 0) {
    const tries = [...bySession].map(([id, sent]) => {
      const pairs = pairInOrder(left, sent);
      if (pairs.length === 0) return null;
      const linked = pairs.some(p => p.linked);
      if (!linked && differentTools(turns, facts.get(id)?.tools)) return null;
      const offset = middle(pairs.map(apart));
      // The first prompt can be well behind the rest: the session was still starting.
      const late = pairs[0].turn === turns[0] && pairs.length >= 3 && apart(pairs[0]) - offset > STEADY_S;
      const counted = late ? pairs.slice(1) : pairs;
      const steady = counted.filter(p => p.linked || Math.abs(apart(p) - offset) <= STEADY_S).length;
      // What OTel sent while this transcript was going on and no transcript has.
      const during = sent.filter(r => !isOther(r) && at(r) >= turns[0].occurredAt + offset - STEADY_S && at(r) <= turns[turns.length - 1].occurredAt + offset + STEADY_S);
      const sure = counted.length >= 2 && pairs.length >= 0.8 * during.length && steady >= 0.7 * counted.length;
      const gap = Math.abs(offset - (known ?? 0));
      const total = Math.max(facts.get(id)?.prompts ?? 0, sent.length);
      const allWords = pairs.every(p => p.words);
      const whole = pairs.length === left.length && pairs.every(p => inTime(apart(p) - (known ?? 0)))
        // A note Claude wrote to itself can be among OTel's redacted prompts, so one more there is allowed for.
        && (pairs.length >= (total === 2 ? 0.6 : 0.5) * total || (total === 2 && sent.length === 2 && pairs[0].row === sent[0]) || (allWords && gap <= ALONE_WITH_WORDS_S));
      const alone = pairs.length === 1 && sent.length === 1 && gap <= (allWords ? ALONE_WITH_WORDS_S : ALONE_S);
      return { id, sent, pairs, sure, linked, usable: sure || linked || whole || alone, offset, gap, like: likeness(turns, pairs.length, facts.get(id), sent.length, sure) };
    }).filter(t => t !== null && t.usable) as Array<{ id: string; sent: OtelPromptRow[]; pairs: Pair[]; sure: boolean; linked: boolean; offset: number; gap: number; like: number }>;
    tries.sort((a, b) => Number(b.linked) - Number(a.linked) || b.pairs.filter(p => p.words).length - a.pairs.filter(p => p.words).length || b.like - a.like || a.gap - b.gap);
    const pick = tries[0];
    if (!pick) break;
    take(pick.pairs);
    if (pick.sure) { cover(pick.sent, pick.offset); known ??= pick.offset; }
    bySession.delete(pick.id);
    left = left.filter(t => !out.byTurn.has(t.messageId));
  }
  return out;
}

/** Whether telemetry was already reporting the session when a prompt was sent: OTel has a prompt before it, or up to `late` seconds after. */
function wasCovered(turn: SessionTurn, covered: TurnMatches['covered'], late: number): boolean {
  // Another transcript's words are on the prompt OTel sent at that time, so this may be the prompt it was.
  if (covered.some(r => r.other && Math.abs(r.at - turn.occurredAt) <= MATCH_WINDOW_S)) return false;
  return covered.some(r => r.at - turn.occurredAt <= late);
}

function flagFor(text: string, customCategories: Awaited<ReturnType<typeof getCustomCategories>>) {
  const pii = detectPiiWithMatches(text);
  const intent = detectIntent(text, customCategories);
  const reasons: string[] = [];
  if (pii.length > 0) reasons.push(`PII detected: ${[...new Set(pii.map(m => m.type))].join(', ')}`);
  if (intent.length > 0) reasons.push(`Intent detected: ${intent.map(m => m.categoryId).join(', ')}`);
  return { pii, intent, flagReason: reasons.length > 0 ? reasons.join(' | ') : null };
}

function replyColumns({ reply, replyAt }: Pick<SessionTurn, 'reply' | 'replyAt'>) {
  return reply
    ? { reply_at: replyAt, reply_opening: reply.opening, reply_words: reply.words, reply_has_code: reply.hasCode ? 1 : 0, reply_model: reply.model }
    : {};
}

interface PendingAlerts {
  pii: Array<{ messageId: string; text: string; matches: PiiMatch[]; via: string }>;
  intent: Array<{ messageId: string; text: string; matches: IntentMatch[] }>;
}

/** A reply that repeats personal data raises an alert against the prompt it answers. */
function queueReplyAlert(pending: PendingAlerts, messageId: string, reply: ReplySummary) {
  const matches = detectPiiWithMatches(reply.opening);
  if (matches.length > 0) pending.pii.push({ messageId, text: reply.opening, matches, via: 'a Claude reply' });
}

async function fetchAllMessages(apiKey: string, family: SessionFamily, sessionId: string): Promise<ComplianceSessionMessage[]> {
  const out: ComplianceSessionMessage[] = [];
  let page: string | undefined;
  do {
    const res = await getSessionMessages(apiKey, family, sessionId, { page, limit: 1000 });
    out.push(...(res.data ?? []));
    page = res.next_page ?? undefined;
  } while (page);
  return out;
}

/**
 * One session's transcript: match, fill, insert. Returns what it wrote. `decided`: the span
 * in which an earlier read, with OTel reporting the session, already decided what a person typed.
 */
export async function syncSession(
  client: TypedClient,
  family: SessionFamily,
  session: ComplianceSession,
  surface: Surface,
  messages: ComplianceSessionMessage[],
  minOccurredAtS: number,
  decided: { from: number; to: number } | null = null,
): Promise<{ prompts: number; filled: number; replies: number; otelSeen: boolean }> {
  const out = { prompts: 0, filled: 0, replies: 0, otelSeen: false };
  const email = session.user?.email_address?.trim();
  if (!email) return out;
  // Cowork prompts lose their <sync_sources> block, kept as synced_resources, as the OTel receiver does.
  const all = buildTurns(messages);
  const turns = all
    .filter(t => t.occurredAt >= minOccurredAtS)
    .map(t => {
      if (surface !== 'cowork') return { ...t, synced: [] as ReturnType<typeof extractSyncSources> };
      const synced = extractSyncSources(t.text);
      return { ...t, text: synced.length > 0 ? stripSyncSources(t.text) : t.text, synced };
    })
    .filter(t => t.text.length > 0);
  if (turns.length === 0) return out;

  const nowS = Math.floor(Date.now() / 1000);
  const userId = await resolveUserByEmail(client, email, session.user?.id ?? email, nowS);
  const customCategories = await getCustomCategories();
  const sessionHint = family === 'local' && surface === 'code' ? claudeCodeSessionIdHint(session.id) : null;
  const cm = schema.coworkMessages;

  // OTel's prompts by this person: all of the session a Claude Code transcript names, whatever its clock says, or those around the session's prompts.
  const lo = Math.min(...turns.map(t => t.occurredAt)) - MATCH_WINDOW_S;
  const hi = Math.max(...turns.map(t => t.occurredAt)) + MATCH_WINDOW_S;
  const rows = (await client
    .select({
      id: cm.id, session_id: cm.session_id, occurred_at: cm.occurred_at, ingested_at: cm.ingested_at,
      content_full: cm.content_full, content_preview: cm.content_preview,
      compliance_message_id: cm.compliance_message_id, reply_opening: cm.reply_opening,
    })
    .from(cm)
    .where(and(
      eq(cm.user_id, userId), eq(cm.message_type, PROMPT_TYPE[surface]), eq(cm.source, 'otel'),
      eq(cm.surface, surface), isNull(cm.product),
      ...(sessionHint ? [eq(cm.session_id, sessionHint)] : [gte(cm.occurred_at, lo), lte(cm.occurred_at, hi)]),
    ))
    .orderBy(asc(cm.occurred_at), asc(cm.seq))) as OtelPromptRow[];
  const facts = sessionHint || rows.length === 0 ? undefined : await sessionFacts(client, [...new Set(rows.map(r => r.session_id))],
    // Where the transcript's start is too old to read, OTel's older prompts are not counted either.
    turns.length < all.length ? Math.min(...turns.map(t => t.occurredAt)) - MATCH_WINDOW_S : 0);
  // Rows this sync inserted on an earlier read of the session, with the reply each had.
  const own = new Map((await client.select({ id: cm.id, reply: cm.reply_opening, session: cm.session_id }).from(cm)
    .where(and(eq(cm.source, 'compliance'), inArray(cm.id, turns.map(t => t.messageId))))).map(r => [r.id, r]));

  const { byTurn: matched, covered } = matchTurns(turns, rows, sessionHint, facts);
  out.otelSeen = matched.size > 0 || covered.length > 0;

  const pending: PendingAlerts = { pii: [], intent: [] };
  // A prompt from before or after telemetry joins OTel's session, so the conversation stays one.
  const sessionId = sessionHint ?? covered[0]?.session_id ?? session.id;
  await withTx(client, async (tx) => {
    const emptied = new Map<string, string>(); // sessions this sync made that may now hold nothing, and the one that took over
    for (const turn of turns) {
      const row = matched.get(turn.messageId);
      const text = turn.text.slice(0, CONTENT_FULL_CHARS);

      if (row) {
        // Stored from here on an earlier read, before OTel's copy could be recognised: OTel's stays.
        const stored = own.get(turn.messageId);
        if (stored && row.id !== turn.messageId) { await removeOwn(tx, turn.messageId); emptied.set(stored.session, row.session_id); }
        // OTel saw this prompt: link it, fill its words if OTel had none, add the reply.
        const set: Record<string, unknown> = { compliance_message_id: turn.messageId, ...replyColumns(turn) };
        if (hasNoWords(row)) {
          const f = flagFor(turn.text, customCategories);
          Object.assign(set, {
            content_preview: text.slice(0, CONTENT_PREVIEW_CHARS), content_full: text,
            flagged: f.flagReason ? 1 : 0, flag_reason: f.flagReason,
          });
          if (f.pii.length > 0) pending.pii.push({ messageId: row.id, text: turn.text, matches: f.pii, via: 'the Compliance API' });
          if (f.intent.length > 0) pending.intent.push({ messageId: row.id, text: turn.text, matches: f.intent });
          out.filled++;
          if (surface === 'code') await storeSpecSigns(tx, { userId, sessionId: row.session_id, product: 'claude', occurredAt: turn.occurredAt }, [specSignFromPrompt(turn.text)]);
        }
        await tx.update(cm).set(set).where(eq(cm.id, row.id));
        if (turn.reply && turn.reply.opening !== row.reply_opening) {
          out.replies++;
          queueReplyAlert(pending, row.id, turn.reply);
        }
        continue;
      }

      if (own.has(turn.messageId)) {
        // Inserted on an earlier read: a turn that carried on since has a later reply and more tools.
        if (turn.reply) {
          await tx.update(cm).set(replyColumns(turn)).where(eq(cm.id, turn.messageId));
          if (turn.reply.opening !== own.get(turn.messageId)!.reply) queueReplyAlert(pending, turn.messageId, turn.reply);
        }
        await writeTools(tx, turn, surface, sessionId, userId, nowS);
        continue;
      }
      // OTel was reporting the session and did not send this prompt: not typed by a person.
      if (wasCovered(turn, covered, sessionHint ? STEADY_S : MATCH_WINDOW_S)) continue;
      // Left out on an earlier read: what has changed since does not make it a person's prompt.
      if (decided && turn.occurredAt >= decided.from && turn.occurredAt <= decided.to) continue;

      const f = flagFor(turn.text, customCategories);
      await tx.insert(cm).values({
        id: turn.messageId, compliance_message_id: turn.messageId,
        session_id: sessionId, user_id: userId,
        message_type: PROMPT_TYPE[surface], surface, source: 'compliance',
        content_preview: text.slice(0, CONTENT_PREVIEW_CHARS), content_full: text,
        flagged: f.flagReason ? 1 : 0, flag_reason: f.flagReason,
        session_location: surface === 'cowork' ? family : null,
        synced_resources: turn.synced.length > 0 ? JSON.stringify(turn.synced) : null,
        occurred_at: turn.occurredAt,
        ...replyColumns(turn),
      }).onConflictDoNothing();
      out.prompts++;
      if (surface === 'code') await storeSpecSigns(tx, { userId, sessionId, product: 'claude', occurredAt: turn.occurredAt }, [specSignFromPrompt(turn.text)]);
      if (turn.reply) { out.replies++; queueReplyAlert(pending, turn.messageId, turn.reply); }
      if (f.pii.length > 0) pending.pii.push({ messageId: turn.messageId, text: turn.text, matches: f.pii, via: 'the Compliance API' });
      if (f.intent.length > 0) pending.intent.push({ messageId: turn.messageId, text: turn.text, matches: f.intent });

      await tx.insert(schema.coworkSessions).values({
        id: sessionId, conversation_id: sessionId, user_id: userId, source: 'compliance',
        started_at: turn.occurredAt, created_at: nowS,
      }).onConflictDoNothing();
      await tx.update(schema.coworkSessions)
        .set({ started_at: sql`LEAST(COALESCE(${schema.coworkSessions.started_at}, ${turn.occurredAt}), ${turn.occurredAt})` })
        .where(eq(schema.coworkSessions.id, sessionId));
      if (surface === 'cowork') await mergeUploadedFiles(tx, sessionId, extractUploadedFilenames(turn.text));
      await writeTools(tx, turn, surface, sessionId, userId, nowS);
    }
    for (const [from, to] of emptied) if (from !== to) await dropEmptySession(tx, from, to);
    // The security checks, saved with the prompts they are about and made after the commit.
    for (const p of pending.pii) await saveAlertCheck(tx, { kind: 'pii', userId, surface, ...p });
    for (const p of pending.intent) await saveAlertCheck(tx, { kind: 'intent', userId, surface, ...p });
  });

  // Words or prompts were added to sessions the "worked first time" judge may have read: it reads them again.
  if (out.filled > 0 || out.prompts > 0) {
    await client.delete(schema.replyOutcomeSessions).where(inArray(schema.replyOutcomeSessions.session_id, [...new Set([sessionId, ...[...matched.values()].map(r => r.session_id)])]));
  }

  if (pending.pii.length > 0 || pending.intent.length > 0) startAlertChecks();
  return out;
}

/** How many prompts telemetry has for each of these Cowork sessions, and the names of the tools used in it. */
async function sessionFacts(client: TypedClient, ids: string[], sinceS: number): Promise<Map<string, SessionFacts>> {
  const cm = schema.coworkMessages;
  const rows = await client.select({ id: cm.session_id, type: cm.message_type, tool: sql<string | null>`CASE WHEN ${cm.message_type} = 'cowork_tool_metadata' THEN ${cm.content_preview} END`, n: sql<number>`COUNT(*)` })
    .from(cm).where(and(inArray(cm.session_id, ids), eq(cm.source, 'otel'), inArray(cm.message_type, [PROMPT_TYPE.cowork, 'cowork_tool_metadata']), gte(cm.occurred_at, sinceS)))
    .groupBy(cm.session_id, cm.message_type, sql`3`);
  const out = new Map<string, { prompts: number; tools: Set<string> }>();
  for (const r of rows) {
    const f = out.get(r.id) ?? { prompts: 0, tools: new Set<string>() };
    if (r.type === PROMPT_TYPE.cowork) f.prompts += Number(r.n); else if (r.tool) f.tools.add(r.tool);
    out.set(r.id, f);
  }
  return out;
}

/** Removes a prompt this sync stored, with its tools, connector calls and gradings. */
async function removeOwn(tx: TypedClient, id: string) {
  const cm = schema.coworkMessages, mcp = schema.coworkMcpInvocations;
  for (const t of [schema.pulseClassifications, schema.pulseEvents, schema.pulseSkillRuns]) await tx.delete(t).where(eq(t.cowork_message_id, id));
  await tx.delete(cm).where(and(eq(cm.source, 'compliance'), or(eq(cm.id, id), like(cm.id, `${id}:tool:%`))));
  await tx.delete(mcp).where(and(eq(mcp.source, 'compliance'), like(mcp.id, `${id}:mcp:%`)));
}

async function mergeUploadedFiles(tx: TypedClient, sessionId: string, names: string[]) {
  if (names.length === 0) return;
  const cs = schema.coworkSessions;
  const current = (await tx.select({ files: cs.files_uploaded }).from(cs).where(eq(cs.id, sessionId)).limit(1))[0];
  let existing: string[] = [];
  try { existing = current?.files ? JSON.parse(current.files) : []; } catch { existing = []; }
  await tx.update(cs).set({ files_uploaded: JSON.stringify(Array.from(new Set([...existing, ...names]))) }).where(eq(cs.id, sessionId));
}

/**
 * The tools Claude used in a turn, for a session OTel never saw: names and
 * whether each worked, never their inputs or results. Cowork keeps a row per
 * tool call (as its OTel receiver does); both surfaces record connector calls.
 * Each row's id is fixed by its message and place in the turn, so writing a
 * turn again adds only what is new.
 */
async function writeTools(tx: TypedClient, turn: SessionTurn, surface: Surface, sessionId: string, userId: string, nowS: number) {
  const mcp = schema.coworkMcpInvocations;
  for (const [i, tool] of turn.tools.entries()) {
    if (surface === 'cowork') {
      await tx.insert(schema.coworkMessages).values({
        id: `${turn.messageId}:tool:${i}`, session_id: sessionId, user_id: userId,
        message_type: 'cowork_tool_metadata', surface, source: 'compliance',
        content_preview: tool.name.slice(0, CONTENT_PREVIEW_CHARS),
        tool_success: tool.success === null ? null : tool.success ? 1 : 0,
        occurred_at: turn.occurredAt,
      }).onConflictDoNothing();
    }
    const connector = connectorOf(tool.name);
    // A connector named by an id (a marketplace connector) is left out until it can be named.
    if (!connector || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(connector.server)) continue;
    await tx.insert(mcp).values({
      id: `${turn.messageId}:mcp:${i}`, user_id: userId, session_id: sessionId,
      mcp_server: connector.server, mcp_tool: connector.tool,
      success: tool.success === false ? 0 : 1,
      source: 'compliance', surface, occurred_at: turn.occurredAt,
    }).onConflictDoNothing();
    if (!isBoardHiddenConnector(connector.server)) {
      await tx.insert(schema.skillLibraryEntries).values({
        name: connector.server, type: 'connector', surface,
        source: 'org', is_published: 0, created_at: nowS, updated_at: nowS,
      }).onConflictDoNothing();
    }
  }
}

/**
 * One list. Every session active since the cursor is listed; a session is
 * read when it has been quiet for SETTLE_S and was not already read at its
 * current updated_at (compliance_sessions). The cursor moves only after the
 * whole list was walked, to just before this run started, because the local
 * list is ordered by creation and a run cannot stop part-way and resume. A
 * failure, or reaching the cap, leaves the cursor where it was; sessions
 * already read are skipped next time without a messages call.
 */
export async function runSessionFamily(
  client: TypedClient,
  apiKey: string,
  family: SessionFamily,
  minOccurredAtS: number,
  cap: number,
  excluded: Set<string>,
): Promise<SessionSyncResult> {
  const result: SessionSyncResult = { sessionsRead: 0, prompts: 0, filled: 0, replies: 0, excluded: 0, errors: [] };
  const nowS = Math.floor(Date.now() / 1000);
  const floorS = family === 'remote' ? Math.max(minOccurredAtS, nowS - REMOTE_MAX_LOOKBACK_S) : minOccurredAtS;
  const floorIso = new Date(floorS * 1000).toISOString();
  const saved = (await getConfigValue(SESSION_CURSOR_KEY[family])) || '';
  const from = saved && saved > floorIso ? saved : floorIso;
  const cs = schema.complianceSessions;
  let complete = true;
  let page: string | undefined;

  try {
    walk: do {
      const res = await listSessions(apiKey, family, { updatedAtGte: from, page, limit: 100 });
      for (const session of res.data ?? []) {
        const surface = session.product_surface ? SESSION_SURFACES[family][session.product_surface] : undefined;
        if (!surface) continue;
        const updatedS = Math.floor(Date.parse(session.updated_at) / 1000);
        if (!Number.isFinite(updatedS) || updatedS > nowS - SETTLE_S) continue; // still active: listed again next run
        const prior = (await client.select({ updated_at: cs.updated_at, otel_seen: cs.otel_seen, read_from: cs.read_from }).from(cs).where(eq(cs.id, session.id)).limit(1))[0];
        if (prior?.updated_at === session.updated_at) continue;
        if (result.sessionsRead >= cap) { complete = false; break walk; }
        result.sessionsRead++;

        let otelSeen = false;
        let prompts = 0;
        if (excluded.has((session.user?.email_address ?? '').trim().toLowerCase())) {
          result.excluded++;
        } else {
          try {
            const messages = await fetchAllMessages(apiKey, family, session.id);
            const decided = prior && Number(prior.otel_seen) === 1 && prior.read_from !== null
              ? { from: Number(prior.read_from), to: Math.floor(Date.parse(prior.updated_at) / 1000) } : null;
            const r = await syncSession(client, family, session, surface, messages, minOccurredAtS, decided);
            result.prompts += r.prompts;
            result.filled += r.filled;
            result.replies += r.replies;
            otelSeen = r.otelSeen;
            prompts = r.prompts + r.filled;
            if (r.prompts > 0) await noteFirstTelemetry(surface);
          } catch (err) {
            if (/\(23/.test(badRecordReason(err) ?? '')) {
              // Two records at odds, which a later read can settle: not marked as read.
              result.errors.push(`a session could not be stored: ${syncErrorText(err)}`);
              continue;
            }
            if (badRecordReason(err)) {
              // It would be refused again every run: leave this session, say so, and go on to the next.
              result.errors.push(`a session could not be stored: ${syncErrorText(err)}`);
            } else if (!(err instanceof ComplianceApiError && err.status === 404)) throw err;
            // Pending or deleted between list and read: comes round again if it changes.
          }
        }
        const values = {
          id: session.id, family, product_surface: session.product_surface,
          updated_at: session.updated_at, synced_at: nowS, otel_seen: otelSeen ? 1 : 0, prompts, read_from: minOccurredAtS,
        };
        await client.insert(cs).values(values).onConflictDoUpdate({ target: cs.id, set: values });
      }
      page = res.next_page ?? undefined;
    } while (page);
  } catch (err) {
    complete = false;
    result.errors.push(syncErrorText(err));
  }

  if (complete) {
    await setConfigValue(SESSION_CURSOR_KEY[family], new Date((nowS - SETTLE_S - CURSOR_OVERLAP_S) * 1000).toISOString());
    // Sessions last active before the floor can never be read again.
    await client.delete(cs).where(and(eq(cs.family, family), sql`${cs.updated_at} < ${floorIso}`));
  }
  return result;
}

/** Both lists, cloud first. No key, no calls. */
export async function runSessionSync(): Promise<SessionSyncResult> {
  const total: SessionSyncResult = { sessionsRead: 0, prompts: 0, filled: 0, replies: 0, excluded: 0, errors: [] };
  const apiKey = await getConfigValue('complianceAccessKey');
  if (!apiKey) return total;

  const client = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  const backfillDays = parseInt(await getConfigValue('complianceBackfillDays') || '30', 10) || 30;
  const cap = parseInt(await getConfigValue('complianceChatsPerRun') || '200', 10) || 200;
  // Resurrection guard, as for Chat: never re-import a prompt that a
  // retention window has already removed. Cowork and Claude Code have their
  // own windows; the narrower bounds both.
  const windows = [
    parseInt(String(await getConfigValue('retentionCoworkDays') ?? ''), 10),
    parseInt(String(await getConfigValue('retentionCodeDays') ?? ''), 10),
  ].filter(d => Number.isFinite(d) && d > 0);
  const floorDays = Math.min(backfillDays, ...windows);
  const minOccurredAtS = nowS - floorDays * 86400;
  const excluded = await loadExcludedEmails();

  for (const family of ['remote', 'local'] as const) {
    const r = await runSessionFamily(client, apiKey, family, minOccurredAtS, cap, excluded);
    total.sessionsRead += r.sessionsRead;
    total.prompts += r.prompts;
    total.filled += r.filled;
    total.replies += r.replies;
    total.excluded += r.excluded;
    total.errors.push(...r.errors.map(e => `${family} sessions: ${e}`));
  }
  return total;
}
