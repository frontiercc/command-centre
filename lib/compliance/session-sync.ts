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
 * In a session OTel saw, a Compliance API prompt that matches no OTel prompt is
 * dropped: OTel sends a prompt event only when a person submits one, so it
 * decides what counts, and text Claude's apps add (lib/compliance/session-turns.ts)
 * can never get in there.
 *
 * Matching is by person and time (MATCH_WINDOW_S), with the words when OTel
 * has them. Session ids are opaque, so the Claude Code session id read from a
 * local session id is used only as a preference between candidates. A session
 * is read once it has been quiet for SETTLE_S, so OTel's rows for it are in.
 */
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { detectPiiWithMatches, type PiiMatch } from '@/lib/pii/detect';
import { createPiiAlertsWithDedup } from '@/lib/alerts/pii-alerts';
import { detectIntent } from '@/lib/intent/detect';
import { createIntentAlerts } from '@/lib/alerts/intent-alerts';
import { getCustomCategories } from '@/lib/intent/custom';
import type { IntentMatch } from '@/lib/intent/types';
import { extractUploadedFilenames } from '@/lib/alerts/file-upload-alerts';
import { isBoardHiddenConnector } from '@/lib/library/built-in-connectors';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { CONTENT_FULL_CHARS, CONTENT_PREVIEW_CHARS } from '@/lib/otel/content-limits';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { noteFirstTelemetry } from '@/lib/setup/first-telemetry';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';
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

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

/** OTel's words and the Compliance API's are the same prompt (OTel caps at 4,000 characters). */
function sameWords(otel: string, api: string): boolean {
  const a = norm(otel);
  const b = norm(api);
  if (!a || !b) return false;
  const n = Math.min(a.length, b.length, 500);
  return a.slice(0, n) === b.slice(0, n);
}

/**
 * Pairs each Compliance API prompt with at most one OTel prompt and the other
 * way round. A pair needs times within MATCH_WINDOW_S (the rows are already
 * the same person's); when OTel has the words they must match. Best pairs
 * first: a row already linked to the message, then matching words, then the
 * hinted Claude Code session, then the smallest time gap.
 */
export function matchTurns(turns: SessionTurn[], rows: OtelPromptRow[], sessionHint: string | null): Map<string, OtelPromptRow> {
  const pairs: Array<{ turn: SessionTurn; row: OtelPromptRow; score: number }> = [];
  for (const turn of turns) {
    for (const row of rows) {
      if (row.compliance_message_id === turn.messageId) { pairs.push({ turn, row, score: -1e9 }); continue; }
      if (row.compliance_message_id) continue; // linked to another message
      const gap = Math.abs(Number(row.occurred_at) - turn.occurredAt);
      if (gap > MATCH_WINDOW_S) continue;
      const stripped = row.content_preview === STRIPPED_MARKER;
      const words = stripped || hasNoWords(row) ? null : (row.content_full ?? row.content_preview ?? '');
      if (words !== null && !sameWords(words, turn.text)) continue;
      let score = gap;
      if (words !== null) score -= 1e6;
      if (sessionHint && row.session_id === sessionHint) score -= 1e5;
      pairs.push({ turn, row, score });
    }
  }
  pairs.sort((a, b) => a.score - b.score);
  const byTurn = new Map<string, OtelPromptRow>();
  const usedRows = new Set<string>();
  for (const p of pairs) {
    if (byTurn.has(p.turn.messageId) || usedRows.has(p.row.id)) continue;
    byTurn.set(p.turn.messageId, p.row);
    usedRows.add(p.row.id);
  }
  return byTurn;
}

function flagFor(text: string, customCategories: Awaited<ReturnType<typeof getCustomCategories>>) {
  const pii = detectPiiWithMatches(text);
  const intent = detectIntent(text, customCategories);
  const reasons: string[] = [];
  if (pii.length > 0) reasons.push(`PII detected: ${[...new Set(pii.map(m => m.type))].join(', ')}`);
  if (intent.length > 0) reasons.push(`Intent detected: ${intent.map(m => m.categoryId).join(', ')}`);
  return { pii, intent, flagReason: reasons.length > 0 ? reasons.join(' | ') : null };
}

function replyColumns(reply: ReplySummary | null) {
  return reply
    ? { reply_opening: reply.opening, reply_words: reply.words, reply_has_code: reply.hasCode ? 1 : 0, reply_model: reply.model }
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

/** One session's transcript: match, fill, insert. Returns what it wrote. */
export async function syncSession(
  client: TypedClient,
  family: SessionFamily,
  session: ComplianceSession,
  surface: Surface,
  messages: ComplianceSessionMessage[],
  minOccurredAtS: number,
): Promise<{ prompts: number; filled: number; replies: number; otelSeen: boolean }> {
  const out = { prompts: 0, filled: 0, replies: 0, otelSeen: false };
  const email = session.user?.email_address?.trim();
  if (!email) return out;
  // Cowork prompts lose their <sync_sources> block, kept as synced_resources, as the OTel receiver does.
  const turns = buildTurns(messages)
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

  // OTel's prompts by this person around the session's prompts.
  const lo = Math.min(...turns.map(t => t.occurredAt)) - MATCH_WINDOW_S;
  const hi = Math.max(...turns.map(t => t.occurredAt)) + MATCH_WINDOW_S;
  const rows = (await client
    .select({
      id: cm.id, session_id: cm.session_id, occurred_at: cm.occurred_at,
      content_full: cm.content_full, content_preview: cm.content_preview,
      compliance_message_id: cm.compliance_message_id, reply_opening: cm.reply_opening,
    })
    .from(cm)
    .where(and(
      eq(cm.user_id, userId), eq(cm.message_type, PROMPT_TYPE[surface]), eq(cm.source, 'otel'),
      eq(cm.surface, surface), isNull(cm.product),
      gte(cm.occurred_at, lo), lte(cm.occurred_at, hi),
    ))) as OtelPromptRow[];
  // Rows this sync inserted on an earlier read of the session.
  const own = new Set((await client.select({ id: cm.id }).from(cm)
    .where(and(eq(cm.source, 'compliance'), inArray(cm.id, turns.map(t => t.messageId))))).map(r => r.id));

  const matched = matchTurns(turns, rows, sessionHint);
  out.otelSeen = matched.size > 0 || (sessionHint !== null && rows.some(r => r.session_id === sessionHint));

  const pending: PendingAlerts = { pii: [], intent: [] };
  const sessionId = sessionHint ?? session.id;
  await withTx(client, async (tx) => {
    for (const turn of turns) {
      const row = matched.get(turn.messageId);
      const text = turn.text.slice(0, CONTENT_FULL_CHARS);

      if (row) {
        // OTel saw this prompt: link it, fill its words if OTel had none, add the reply.
        const set: Record<string, unknown> = { compliance_message_id: turn.messageId, ...replyColumns(turn.reply) };
        if (hasNoWords(row)) {
          const f = flagFor(text, customCategories);
          Object.assign(set, {
            content_preview: text.slice(0, CONTENT_PREVIEW_CHARS), content_full: text,
            flagged: f.flagReason ? 1 : 0, flag_reason: f.flagReason,
          });
          if (f.pii.length > 0) pending.pii.push({ messageId: row.id, text, matches: f.pii, via: 'the Compliance API' });
          if (f.intent.length > 0) pending.intent.push({ messageId: row.id, text, matches: f.intent });
          out.filled++;
        }
        await tx.update(cm).set(set).where(eq(cm.id, row.id));
        if (turn.reply && turn.reply.opening !== row.reply_opening) {
          out.replies++;
          queueReplyAlert(pending, row.id, turn.reply);
        }
        continue;
      }

      if (own.has(turn.messageId)) {
        // Inserted on an earlier read: only the reply can have changed.
        if (turn.reply) await tx.update(cm).set(replyColumns(turn.reply)).where(eq(cm.id, turn.messageId));
        continue;
      }
      if (out.otelSeen) continue; // OTel saw the session and not this prompt: not typed by a person

      const f = flagFor(text, customCategories);
      await tx.insert(cm).values({
        id: turn.messageId, compliance_message_id: turn.messageId,
        session_id: sessionId, user_id: userId,
        message_type: PROMPT_TYPE[surface], surface, source: 'compliance',
        content_preview: text.slice(0, CONTENT_PREVIEW_CHARS), content_full: text,
        flagged: f.flagReason ? 1 : 0, flag_reason: f.flagReason,
        session_location: surface === 'cowork' ? family : null,
        synced_resources: turn.synced.length > 0 ? JSON.stringify(turn.synced) : null,
        occurred_at: turn.occurredAt,
        ...replyColumns(turn.reply),
      }).onConflictDoNothing();
      out.prompts++;
      if (turn.reply) { out.replies++; queueReplyAlert(pending, turn.messageId, turn.reply); }
      if (f.pii.length > 0) pending.pii.push({ messageId: turn.messageId, text, matches: f.pii, via: 'the Compliance API' });
      if (f.intent.length > 0) pending.intent.push({ messageId: turn.messageId, text, matches: f.intent });

      await tx.insert(schema.coworkSessions).values({
        id: sessionId, conversation_id: sessionId, user_id: userId, source: 'compliance',
        started_at: turn.occurredAt, created_at: nowS,
      }).onConflictDoNothing();
      await tx.update(schema.coworkSessions)
        .set({ started_at: sql`LEAST(COALESCE(${schema.coworkSessions.started_at}, ${turn.occurredAt}), ${turn.occurredAt})` })
        .where(eq(schema.coworkSessions.id, sessionId));
      if (surface === 'cowork') await mergeUploadedFiles(tx, sessionId, extractUploadedFilenames(text));
      await writeTools(tx, turn, surface, sessionId, userId, nowS);
    }
  });

  // Alerts after the commit, as in the Chat sync: an alert written for a row
  // that rolled back would point at nothing.
  for (const p of pending.pii) {
    createPiiAlertsWithDedup(userId, p.matches, p.text, p.messageId, surface, p.via).catch((e: Error) => {
      console.error('[compliance-sessions] PII alert failed:', e.message);
    });
  }
  for (const p of pending.intent) {
    createIntentAlerts(userId, surface, p.messageId, p.text, p.matches).catch(() => { /* must not break the sync */ });
  }
  return out;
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
 */
async function writeTools(tx: TypedClient, turn: SessionTurn, surface: Surface, sessionId: string, userId: string, nowS: number) {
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
    await tx.insert(schema.coworkMcpInvocations).values({
      id: uuidv4(), user_id: userId, session_id: sessionId,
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
        const prior = (await client.select({ updated_at: cs.updated_at }).from(cs).where(eq(cs.id, session.id)).limit(1))[0];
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
            const r = await syncSession(client, family, session, surface, messages, minOccurredAtS);
            result.prompts += r.prompts;
            result.filled += r.filled;
            result.replies += r.replies;
            otelSeen = r.otelSeen;
            prompts = r.prompts + r.filled;
            if (r.prompts > 0) await noteFirstTelemetry(surface);
          } catch (err) {
            if (!(err instanceof ComplianceApiError && err.status === 404)) throw err;
            // Pending or deleted between list and read: comes round again if it changes.
          }
        }
        const values = {
          id: session.id, family, product_surface: session.product_surface,
          updated_at: session.updated_at, synced_at: nowS, otel_seen: otelSeen ? 1 : 0, prompts,
        };
        await client.insert(cs).values(values).onConflictDoUpdate({ target: cs.id, set: values });
      }
      page = res.next_page ?? undefined;
    } while (page);
  } catch (err) {
    complete = false;
    result.errors.push(err instanceof Error ? err.message : String(err));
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
