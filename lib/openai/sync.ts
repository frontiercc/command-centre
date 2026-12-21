// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// OpenAI sync: reads the ChatGPT and Codex export files and stores each
// person's prompts where the matching Claude prompts already live, so every
// page that reads them works unchanged:
//
//   ChatGPT Chat and Work user messages → cowork_messages, surface 'cowork',
//     message_type 'cowork_user_message', one session per conversation,
//     source 'chatgpt_chat' / 'chatgpt_work'
//   Codex PROMPT_SENT                    → cowork_messages, surface 'code',
//     message_type 'code_user_message', one session per Codex session,
//     source 'codex'
//
// Two kinds of activity are kept beside the prompts, for Top skills and Top
// connectors (no text is stored):
//   ChatGPT assistant messages' skills_used_names → cowork_skill_invocations
//   Codex APP_MCP_CALL                            → cowork_mcp_invocations
//     (a CODEX_WORK_* app's call is ChatGPT Work's, as for prompts)
//
// Prompts are checked for personal data and risky intent exactly as the OTel
// receivers check Claude prompts, and alert once, on the first insert.
//
// Spend is kept apart from Claude's spend, so no page shows it under a Claude
// label (migration 0043):
//   COSTS (organisation route)            → openai_costs, one row per person,
//     model, product and app per hour
//   ChatGPT assistant messages             → openai_replies, model and time
//     only, to share each hourly cost across that hour's conversations
//   CODEX_TURN                             → codex_turns, tokens to price from
//     the rates table, with OpenAI's own estimate beside them
// Reply TEXT is never stored.
//
// Codex tool calls (TOOL_CALL_COMPLETED / TOOL_CALL_FAILED) → codex_actions,
// one row each with whether it failed and whether it was a `git commit`, for
// Developer Pulse. The command is read to spot a commit and never stored.
//
// ChatGPT Work also appears in CODEX_LOG with a CODEX_WORK_* app, carrying the
// same prompt. Work is taken from CONVERSATION_MESSAGE only, so those Codex
// log records are skipped rather than stored twice.
//
// Files are walked oldest first per log type from a saved cursor (the last
// file's end_time). The cursor moves only after a file is fully stored, so a
// failure retries that file next run. Delivery is at least once: every row id
// is derived from OpenAI's own ids, so a repeated event is a no-op.
import { and, desc, eq, inArray, lte, ne, sql } from 'drizzle-orm';
import { connectorOf, summariseReply } from '@/lib/compliance/session-turns';
import { badRecordReason, syncErrorText } from '@/lib/db/bad-record';
import { agentActionsOn, agentActionsSince, storeAgentAction } from '@/lib/agent-actions/store';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { getConfigValue, setConfigValue, deleteConfigValues } from '@/lib/config';
import { detectPiiWithMatches, type PiiMatch } from '@/lib/pii/detect';
import { detectIntent } from '@/lib/intent/detect';
import { getCustomCategories } from '@/lib/intent/custom';
import type { IntentMatch } from '@/lib/intent/types';
import { createIntentAlerts } from '@/lib/alerts/intent-alerts';
import { createPiiAlertsWithDedup } from '@/lib/alerts/pii-alerts';
import { recordPiiAlertFailure } from '@/lib/alerts/pii-alert-failure';
import { createFileUploadAlerts } from '@/lib/alerts/file-upload-alerts';
import { CONTENT_PREVIEW_CHARS, CONTENT_FULL_CHARS } from '@/lib/otel/content-limits';
import { replyOutputNames } from '@/lib/otel/output-name';
import { resolveOtelUser } from '@/lib/otel/resolve-user';
import { openAiAccountOf, noteOpenAiAccount, type NewConflict } from '@/lib/openai/identity';
import { raiseIdentityConflictAlert } from '@/lib/otel/resolve-user';
import { isPlainEmail } from '@/lib/email/address';
import { listLogFiles, downloadLogFile, parseJsonl, type LogScope, type OpenAiEventType } from './client';
import { OPENAI_SOURCE_LABELS, OPENAI_USER_SOURCE, type OpenAiSource } from './sources';
import { noteFirstTelemetry } from '@/lib/setup/first-telemetry';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/** Log types the sync reads. COSTS is listed by organisation, the rest by workspace. */
export const SYNCED_TYPES: OpenAiEventType[] = ['CONVERSATION_MESSAGE', 'CODEX_LOG', 'CODEX_TURN', 'COSTS'];

/**
 * Downloads are paced so one run stays under OpenAI's 100 requests a minute
 * on the download route (~92 a minute), and capped per run so a first
 * backfill spreads over several runs instead of one very long one.
 */
export const MIN_DOWNLOAD_GAP_MS = 650;
export const DEFAULT_FILES_PER_RUN = 300;
/** OpenAI keeps export files for 30 days, so a first run never looks further back. */
export const MAX_BACKFILL_DAYS = 30;

export interface OpenAiSyncStats {
  files: number;
  records: number;
  prompts: Record<OpenAiSource, number>;
  /** Records already stored (OpenAI delivers at least once). */
  repeats: number;
  /** ChatGPT Work prompts seen again in the Codex log and skipped. */
  workInCodexLog: number;
  /** Records with no single plain email, so no person to attach them to. */
  noPerson: number;
  /** Records older than the backfill or retention window. */
  tooOld: number;
  /** Records for people on the exclusion list (Admin → Ingestion), dropped unstored. */
  excluded: number;
  /** Skill uses (ChatGPT) and connector calls (Codex, ChatGPT Work) stored. */
  skillUses: number;
  connectorCalls: number;
  /** Spend records stored: ChatGPT replies, Codex turns and hourly costs. */
  replies: number;
  codexTurns: number;
  costRecords: number;
  /** Codex tool calls stored (Developer Pulse's actions, failures and commits). */
  codexActions: number;
  /** ChatGPT and Codex reply openings kept on their prompts (first 50 words). */
  replyOpenings: number;
  badLines: number;
  errors: string[];
  /**
   * The key was removed or replaced while this run was going: it stopped
   * before the next file and kept no sync position, so Remove leaves nothing
   * behind and a new key starts again.
   */
  keyChanged?: boolean;
}

export function emptyStats(): OpenAiSyncStats {
  return {
    files: 0, records: 0, prompts: { chatgpt_chat: 0, chatgpt_work: 0, codex: 0 },
    repeats: 0, workInCodexLog: 0, noPerson: 0, tooOld: 0, excluded: 0, skillUses: 0, connectorCalls: 0,
    replies: 0, codexTurns: 0, costRecords: 0, codexActions: 0, replyOpenings: 0, badLines: 0, errors: [],
  };
}

// ── Record shapes (only the fields read) ────────────────────────────────────
interface Envelope {
  event_id?: string;
  type?: string;
  timestamp?: string;
  actor?: { type?: string; user_id?: string; user_email?: string };
}
interface ConversationMessageRecord extends Envelope {
  message?: {
    id?: string;
    created_at?: string;
    author?: { type?: string; client_type?: string; model?: string; skills_used_names?: string[] };
    content?: { type?: string; value?: string | null };
    files?: Array<{ id?: string; name?: string }>;
  };
  conversation?: { id?: string; mode?: string };
}
interface CodexLogRecord extends Envelope {
  event_type?: string;
  client_id?: string;
  event_details?: {
    session_id?: string; prompt_text?: string; model?: string;
    // PROMPT_RESPONSE_RECEIVED: Codex's reply (its first 50 words are kept, lib/compliance/session-turns.ts).
    response_text?: string;
    // APP_MCP_CALL: the MCP tool's name and optional metadata naming its connector.
    name?: string; tool_meta?: { connector?: unknown };
    // TOOL_CALL_*: the tool and its input (read only to spot a commit).
    tool_name?: string; tool_input?: unknown; call_id?: string; tool_call_id?: string;
  };
}

interface CodexTurnRecord extends Envelope {
  payload?: {
    turn_id?: string; turn_key?: string; session_id?: string; thread_id?: string; product_client_id?: string; model?: string;
    started_at?: string; completed_at?: string; credits?: number; estimated_cost_usd?: number; cost_usd?: number; tags?: string[];
    token_usage?: { uncached_input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  };
}
interface CostLine {
  cost?: { value?: number; unit?: string };
  estimated_cost_usd?: { value?: number };
}
interface CostsRecord extends Envelope {
  payload?: {
    day?: string; hour?: number; product?: string; client?: string; model?: string;
    identity?: { email?: string; agent?: { name?: string } };
    measures?: {
      usage?: { text_input_tokens?: number; text_cached_input_tokens?: number; text_output_tokens?: number };
      billing?: CostLine[];
    };
  };
}

/** A prompt ready to store, after every check that needs no database. */
export interface PromptRow {
  id: string;
  sessionId: string;
  source: OpenAiSource;
  surface: 'cowork' | 'code';
  messageType: 'cowork_user_message' | 'code_user_message';
  email: string;
  text: string;
  model: string | null;
  occurredAt: number;
  /** Names of files the person attached (ChatGPT only). */
  fileNames: string[];
}

export type Interpretation =
  | { kind: 'prompt'; row: PromptRow }
  | { kind: 'skip'; reason: 'not_a_prompt' | 'work_in_codex_log' | 'no_person' | 'too_old' };

function toSeconds(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Decides what one export record becomes. Pure, so every rule is testable on
 * its own: which records are prompts, which surface and source they take, and
 * the ids that make a repeated delivery a no-op.
 */
export function interpretRecord(raw: unknown, floors: { cowork: number; code: number }): Interpretation {
  const rec = raw as Envelope;
  if (!rec || typeof rec !== 'object') return { kind: 'skip', reason: 'not_a_prompt' };

  if (rec.type === 'CONVERSATION_MESSAGE') {
    const r = rec as ConversationMessageRecord;
    const m = r.message;
    if (m?.author?.type !== 'user' || m.content?.type !== 'text') return { kind: 'skip', reason: 'not_a_prompt' };
    const text = (m.content.value ?? '').trim();
    if (!text || !m.id || !r.conversation?.id) return { kind: 'skip', reason: 'not_a_prompt' };
    const email = r.actor?.user_email ?? '';
    if (!isPlainEmail(email)) return { kind: 'skip', reason: 'no_person' };
    const occurredAt = toSeconds(m.created_at) ?? toSeconds(r.timestamp);
    if (occurredAt === null) return { kind: 'skip', reason: 'not_a_prompt' };
    if (occurredAt < floors.cowork) return { kind: 'skip', reason: 'too_old' };
    const isWork = r.conversation.mode === 'work';
    return {
      kind: 'prompt',
      row: {
        // Keyed on OpenAI's message id: an edited message arrives as a new
        // event with the same message id and keeps the first version stored.
        id: `chatgpt:${m.id}`,
        sessionId: `chatgpt:${r.conversation.id}`,
        source: isWork ? 'chatgpt_work' : 'chatgpt_chat',
        surface: 'cowork',
        messageType: 'cowork_user_message',
        email,
        text,
        model: null,
        occurredAt,
        fileNames: (m.files ?? []).map(f => f.name).filter((n): n is string => !!n),
      },
    };
  }

  if (rec.type === 'CODEX_LOG') {
    const r = rec as CodexLogRecord;
    if (r.event_type !== 'PROMPT_SENT') return { kind: 'skip', reason: 'not_a_prompt' };
    if ((r.client_id ?? '').startsWith('CODEX_WORK_')) return { kind: 'skip', reason: 'work_in_codex_log' };
    const text = (r.event_details?.prompt_text ?? '').trim();
    const sessionId = r.event_details?.session_id;
    if (!text || !sessionId || !r.event_id) return { kind: 'skip', reason: 'not_a_prompt' };
    const email = r.actor?.user_email ?? '';
    if (!isPlainEmail(email)) return { kind: 'skip', reason: 'no_person' };
    const occurredAt = toSeconds(r.timestamp);
    if (occurredAt === null) return { kind: 'skip', reason: 'not_a_prompt' };
    if (occurredAt < floors.code) return { kind: 'skip', reason: 'too_old' };
    return {
      kind: 'prompt',
      row: {
        id: `codex:${r.event_id}`,
        sessionId: `codex:${sessionId}`,
        source: 'codex',
        surface: 'code',
        messageType: 'code_user_message',
        email,
        text,
        model: r.event_details?.model ?? null,
        occurredAt,
        fileNames: [],
      },
    };
  }

  return { kind: 'skip', reason: 'not_a_prompt' };
}

/** A ChatGPT or Codex reply: its first 50 words are kept on the prompt it answered. */
export interface ReplyRow { platform: 'chatgpt' | 'codex'; sessionId: string; email: string; occurredAt: number; text: string; model: string | null }

/**
 * Decides whether a record is a ChatGPT or Codex reply. Pure, like interpretRecord. ChatGPT: an
 * assistant CONVERSATION_MESSAGE with text. Codex: a CODEX_LOG PROMPT_RESPONSE_RECEIVED with
 * response_text (ChatGPT Work's CODEX_WORK_* records are left out, as for prompts).
 */
export function interpretReply(raw: unknown, floors: { cowork: number; code: number }): ReplyRow | null {
  const rec = raw as Envelope;
  if (!rec || typeof rec !== 'object') return null;
  const email = rec.actor?.user_email ?? '';
  if (!isPlainEmail(email)) return null;
  if (rec.type === 'CONVERSATION_MESSAGE') {
    const r = rec as ConversationMessageRecord;
    const m = r.message;
    if (m?.author?.type !== 'assistant' || m.content?.type !== 'text' || !r.conversation?.id) return null;
    const text = (m.content.value ?? '').trim();
    const occurredAt = toSeconds(m.created_at) ?? toSeconds(r.timestamp);
    if (!text || occurredAt === null || occurredAt < floors.cowork) return null;
    return { platform: 'chatgpt', sessionId: `chatgpt:${r.conversation.id}`, email, occurredAt, text, model: m.author.model ?? null };
  }
  if (rec.type === 'CODEX_LOG') {
    const r = rec as CodexLogRecord;
    if (r.event_type !== 'PROMPT_RESPONSE_RECEIVED' || (r.client_id ?? '').startsWith('CODEX_WORK_')) return null;
    const text = (r.event_details?.response_text ?? '').trim();
    const sessionId = r.event_details?.session_id;
    const occurredAt = toSeconds(r.timestamp);
    if (!text || !sessionId || occurredAt === null || occurredAt < floors.code) return null;
    return { platform: 'codex', sessionId: `codex:${sessionId}`, email, occurredAt, text, model: r.event_details?.model ?? null };
  }
  return null;
}

/** Skills a ChatGPT reply used, or a connector call from the Codex log. No text. */
export type ActivityRow =
  | {
      kind: 'skills';
      messageId: string; sessionId: string; source: OpenAiSource; surface: 'cowork';
      email: string; occurredAt: number; skills: string[];
    }
  | {
      kind: 'connector';
      id: string; sessionId: string; source: OpenAiSource; surface: 'cowork' | 'code';
      email: string; occurredAt: number; server: string; tool: string;
    };

/**
 * Decides whether a record that is not a prompt carries a skill use or a
 * connector call. Pure, like interpretRecord.
 *
 * APP_MCP_CALL documents the MCP tool name and optional tool_meta "such as
 * connector"; the connector is read from tool_meta.connector, else from the
 * tool name's prefix before the first dot ("linear.create_issue"). A call
 * naming neither is not kept. It documents no session, so a call carrying
 * none is stored under its own id.
 */
export function interpretActivity(raw: unknown, floors: { cowork: number; code: number }): ActivityRow | null {
  const rec = raw as Envelope;
  if (!rec || typeof rec !== 'object') return null;
  const email = rec.actor?.user_email ?? '';
  if (!isPlainEmail(email)) return null;

  if (rec.type === 'CONVERSATION_MESSAGE') {
    const r = rec as ConversationMessageRecord;
    const m = r.message;
    if (m?.author?.type !== 'assistant' || !m.id || !r.conversation?.id) return null;
    const skills = Array.from(new Set((m.author.skills_used_names ?? [])
      .filter((n): n is string => typeof n === 'string' && n.trim().length > 0).map((n) => n.trim())));
    if (skills.length === 0) return null;
    const occurredAt = toSeconds(m.created_at) ?? toSeconds(r.timestamp);
    if (occurredAt === null || occurredAt < floors.cowork) return null;
    return {
      kind: 'skills', messageId: m.id, sessionId: `chatgpt:${r.conversation.id}`,
      source: r.conversation.mode === 'work' ? 'chatgpt_work' : 'chatgpt_chat', surface: 'cowork',
      email, occurredAt, skills,
    };
  }

  if (rec.type === 'CODEX_LOG') {
    const r = rec as CodexLogRecord;
    if (r.event_type !== 'APP_MCP_CALL' || !r.event_id) return null;
    const name = (r.event_details?.name ?? '').trim();
    const meta = r.event_details?.tool_meta?.connector;
    const dot = name.indexOf('.');
    const server = (typeof meta === 'string' && meta.trim()) ? meta.trim() : dot > 0 ? name.slice(0, dot) : '';
    if (!server || !name) return null;
    const tool = dot > 0 && name.slice(0, dot) === server ? name.slice(dot + 1) : name;
    const work = (r.client_id ?? '').startsWith('CODEX_WORK_');
    const occurredAt = toSeconds(r.timestamp);
    if (occurredAt === null || occurredAt < (work ? floors.cowork : floors.code)) return null;
    const session = r.event_details?.session_id;
    return {
      kind: 'connector', id: `codex-mcp:${r.event_id}`,
      sessionId: session ? (work ? `chatgpt-work:${session}` : `codex:${session}`) : `codex-mcp:${r.event_id}`,
      source: work ? 'chatgpt_work' : 'codex', surface: work ? 'cowork' : 'code',
      email, occurredAt, server, tool,
    };
  }
  return null;
}

/** A Codex tool call ready to store: whether it failed and whether it was a commit. No text. */
export interface CodexActionRow {
  id: string; sessionId: string; email: string; toolName: string | null;
  failed: boolean; commits: number; occurredAt: number;
}

/**
 * True when a tool input runs `git commit`. Reads a shell command given as an
 * argument list (["git", "commit", ...]), an object with a `command` list or
 * string, or a plain string. The input itself is never kept.
 */
export function isGitCommit(input: unknown): boolean {
  let v: unknown = input;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { /* a plain command string */ }
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) v = (v as { command?: unknown; cmd?: unknown }).command ?? (v as { cmd?: unknown }).cmd;
  const words = Array.isArray(v)
    ? v.filter((w): w is string => typeof w === 'string')
    : typeof v === 'string' ? v.trim().split(/\s+/) : [];
  // `bash -lc "git commit ..."` and the like: look inside the last argument too.
  const flat = words.flatMap((w) => w.includes(' ') ? w.trim().split(/\s+/) : [w]);
  for (let i = 0; i < flat.length - 1; i++) {
    if (flat[i] === 'git' && flat[i + 1] === 'commit') return true;
  }
  return false;
}

/**
 * A Codex tool call from the Codex log, or null. ChatGPT Work's calls
 * (CODEX_WORK_* apps) are not Codex work and are skipped. Pure.
 */
export function interpretCodexAction(raw: unknown, floors: { cowork: number; code: number }): CodexActionRow | null {
  const r = raw as CodexLogRecord;
  if (!r || typeof r !== 'object' || r.type !== 'CODEX_LOG') return null;
  if (r.event_type !== 'TOOL_CALL_COMPLETED' && r.event_type !== 'TOOL_CALL_FAILED') return null;
  if ((r.client_id ?? '').startsWith('CODEX_WORK_')) return null;
  const d = r.event_details;
  const sessionId = d?.session_id;
  if (!sessionId || !r.event_id) return null;
  const email = r.actor?.user_email ?? '';
  if (!isPlainEmail(email)) return null;
  const occurredAt = toSeconds(r.timestamp);
  if (occurredAt === null || occurredAt < floors.code) return null;
  const failed = r.event_type === 'TOOL_CALL_FAILED';
  return {
    id: `codex-action:${r.event_id}`, sessionId: `codex:${sessionId}`, email,
    toolName: d?.tool_name ?? null, failed,
    commits: !failed && isGitCommit(d?.tool_input) ? 1 : 0,
    occurredAt,
  };
}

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

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0];
  return local.split(/[._-]/).filter(Boolean).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

interface PendingAlert {
  userId: string;
  source: OpenAiSource;
  surface: 'cowork' | 'code';
  messageId: string;
  sessionId: string;
  text: string;
  pii: PiiMatch[];
  intent: IntentMatch[];
  /** Names of files attached to the message (ChatGPT only). */
  files: string[];
  /** Set for a reply's opening: the alert says it was found in a ChatGPT or Codex reply. */
  via?: string;
}

/**
 * Stores one file's records in a single transaction. Returns the alerts to
 * raise once it has committed, so no alert is ever raised for a row that was
 * rolled back.
 */
async function storeRecords(
  client: TypedClient,
  records: unknown[],
  floors: { cowork: number; code: number },
  stats: OpenAiSyncStats,
  userCache: Map<string, string>,
  excluded: ReadonlySet<string> = new Set(),
): Promise<PendingAlert[]> {
  const nowS = Math.floor(Date.now() / 1000);
  const customCategories = await getCustomCategories();
  const pending: PendingAlert[] = [];
  const recordActions = await agentActionsOn();
  const actionsSince = await agentActionsSince();
  // Identity conflicts this file created; their alerts are raised after it commits.
  const newConflicts: NewConflict[] = [];

  await withTx(client, async (tx) => {
    // Accounts already checked in this file: an account seen with the person
    // it first resolved to needs no further reads; a clashing one counts each record.
    const accountsOk = new Set<string>();
    newConflicts.length = 0;
    const personFor = async (email: string, surface: 'cowork' | 'code', openaiUserId: string | null = null): Promise<string> => {
      const key = email.trim().toLowerCase();
      let userId = userCache.get(key);
      if (!userId) {
        const resolved = await resolveOtelUser(tx, {
          email,
          installationId: null,
          displayName: displayNameFromEmail(email),
          department: null,
          surface,
          nowS,
          eventCount: 1,
          userSource: OPENAI_USER_SOURCE,
        });
        userId = resolved.userId;
        userCache.set(key, userId);
      }
      // One OpenAI account under a second email: an identity conflict (lib/openai/identity.ts).
      if (openaiUserId) {
        const accountKey = `${openaiUserId}\u0000${key}`;
        if (!accountsOk.has(accountKey)) {
          const noted = await noteOpenAiAccount(tx, { openaiUserId, email, userId, surface, nowS });
          if (noted.outcome === 'ok') accountsOk.add(accountKey);
          if (noted.created) newConflicts.push(noted.created);
        }
      }
      return userId;
    };

    // The same exclusion list as Claude's telemetry: nothing is written for
    // these people, no prompt, activity or spend, and no alert is raised.
    const isExcluded = (email: string | null) => !!email && excluded.has(email.trim().toLowerCase());
    // Each person's latest prompt in this file, written once at the end: the
    // OTel receivers keep users.last_seen_at current, and so does this.
    const lastSeen = new Map<string, number>();
    // Stored once every prompt in the file is: a file does not promise its records are in order.
    const replies: ReplyRow[] = [];

    for (const raw of records) {
      stats.records++;
      const it = interpretRecord(raw, floors);
      if (it.kind === 'skip') {
        if (it.reason === 'work_in_codex_log') stats.workInCodexLog++;
        else if (it.reason === 'no_person') stats.noPerson++;
        else if (it.reason === 'too_old') stats.tooOld++;
        else {
          const activity = interpretActivity(raw, floors);
          const action = interpretCodexAction(raw, floors);
          const spend = interpretSpend(raw, floors);
          const reply = interpretReply(raw, floors);
          if (isExcluded(activity?.email ?? action?.email ?? spend?.email ?? reply?.email ?? null)) { stats.excluded++; continue; }
          if (reply) replies.push(reply);
          if (activity) await storeActivity(tx, activity, await personFor(activity.email, activity.surface, openAiAccountOf(raw, activity.email)), stats);
          if (action) {
            const inserted = await tx.insert(schema.codexActions).values({
              id: action.id, user_id: await personFor(action.email, 'code', openAiAccountOf(raw, action.email)), session_id: action.sessionId,
              tool_name: action.toolName, failed: action.failed ? 1 : 0, commit_count: action.commits,
              occurred_at: action.occurredAt,
            }).onConflictDoNothing().returning({ id: schema.codexActions.id });
            if (inserted.length > 0) stats.codexActions++;
            if (recordActions && action.occurredAt >= actionsSince) {
              const log = raw as CodexLogRecord;
              // A connector's tool is named mcp__<connector>__<tool>, as Claude's are: its arguments are never kept.
              const connector = connectorOf(action.toolName ?? '');
              await storeAgentAction(tx, {
                id: action.id, userId: await personFor(action.email, 'code', openAiAccountOf(raw, action.email)), surface: 'code', source: 'codex',
                sessionId: action.sessionId, occurredAt: action.occurredAt, occurredMs: Date.parse(String(log.timestamp)) || null, toolName: connector?.tool ?? action.toolName ?? 'unknown', connector: connector?.server ?? null,
                toolInput: log.event_details?.tool_input, outcome: action.failed ? 'failed' : 'succeeded', client: log.client_id ?? null,
              });
            }
          }
          if (spend) {
            const surface = spend.kind === 'turn' || (spend.kind === 'cost' && spend.product === 'codex') ? 'code' : 'cowork';
            await storeSpend(tx, spend, spend.email ? await personFor(spend.email, surface, openAiAccountOf(raw, spend.email)) : null, stats);
          }
        }
        continue;
      }
      const row = it.row;
      if (isExcluded(row.email)) { stats.excluded++; continue; }
      const userId = await personFor(row.email, row.surface, openAiAccountOf(raw, row.email));

      const piiMatches = detectPiiWithMatches(row.text);
      const intentMatches = detectIntent(row.text, customCategories);
      const reasons: string[] = [];
      if (piiMatches.length > 0) reasons.push(`PII detected: ${piiMatches.map(m => m.type).join(', ')}`);
      if (intentMatches.length > 0) reasons.push(`Intent detected: ${intentMatches.map(m => m.categoryId).join(', ')}`);
      const flagReason = reasons.length > 0 ? reasons.join(' | ') : null;

      const inserted = await tx.insert(schema.coworkMessages).values({
        id: row.id,
        session_id: row.sessionId,
        user_id: userId,
        message_type: row.messageType,
        surface: row.surface,
        source: row.source,
        model: row.model,
        content_preview: row.text.slice(0, CONTENT_PREVIEW_CHARS),
        content_full: row.text.slice(0, CONTENT_FULL_CHARS),
        flagged: flagReason ? 1 : 0,
        flag_reason: flagReason,
        occurred_at: row.occurredAt,
      }).onConflictDoNothing().returning({ id: schema.coworkMessages.id });

      if (inserted.length === 0) { stats.repeats++; continue; }
      stats.prompts[row.source]++;
      await takeOverReply(tx, row.id, row.sessionId, row.occurredAt);
      lastSeen.set(userId, Math.max(lastSeen.get(userId) ?? 0, row.occurredAt));

      if (row.surface === 'cowork') {
        // One Cowork session per ChatGPT conversation, as the OTel receiver
        // keeps one per Cowork session; attached file names join its uploads.
        await tx.insert(schema.coworkSessions).values({
          id: row.sessionId,
          conversation_id: row.sessionId,
          user_id: userId,
          source: row.source,
          started_at: row.occurredAt,
          created_at: nowS,
        }).onConflictDoNothing();
        await tx.update(schema.coworkSessions)
          .set({ started_at: sql`LEAST(COALESCE(${schema.coworkSessions.started_at}, ${row.occurredAt}), ${row.occurredAt})` })
          .where(eq(schema.coworkSessions.id, row.sessionId));
        if (row.fileNames.length > 0) {
          const current = (await tx.select({ files: schema.coworkSessions.files_uploaded })
            .from(schema.coworkSessions).where(eq(schema.coworkSessions.id, row.sessionId)).limit(1))[0];
          let existing: string[] = [];
          try { existing = current?.files ? JSON.parse(current.files) : []; } catch { existing = []; }
          const merged = Array.from(new Set([...existing, ...row.fileNames]));
          await tx.update(schema.coworkSessions)
            .set({ files_uploaded: JSON.stringify(merged) })
            .where(eq(schema.coworkSessions.id, row.sessionId));
        }
      }

      const files = row.surface === 'cowork' ? row.fileNames : [];
      if (piiMatches.length > 0 || intentMatches.length > 0 || files.length > 0) {
        pending.push({ userId, source: row.source, surface: row.surface, messageId: row.id, sessionId: row.sessionId, text: row.text, pii: piiMatches, intent: intentMatches, files });
      }
    }

    for (const reply of replies.sort((a, b) => a.occurredAt - b.occurredAt)) {
      const stored = await storeReply(tx, reply);
      if (!stored) continue;
      stats.replyOpenings++;
      const matches = detectPiiWithMatches(stored.opening);
      if (matches.length > 0) {
        pending.push({
          userId: stored.userId, source: stored.source, surface: reply.platform === 'codex' ? 'code' : 'cowork',
          messageId: stored.promptId, sessionId: reply.sessionId, text: stored.opening, pii: matches, intent: [], files: [],
          via: reply.platform === 'codex' ? 'a Codex reply' : 'a ChatGPT reply',
        });
      }
    }

    // The prompt's own time, never the sync's (the export runs hours behind),
    // and never moved backwards by an older file.
    for (const [userId, at] of lastSeen) {
      await tx.update(schema.users)
        .set({ last_seen_at: sql`GREATEST(COALESCE(${schema.users.last_seen_at}, 0), ${at})` })
        .where(eq(schema.users.id, userId));
    }
  });

  for (const c of newConflicts) await raiseIdentityConflictAlert(client, c.input, c.conflictId);
  return pending;
}

const isPrompt = () => inArray(schema.coworkMessages.message_type, ['cowork_user_message', 'code_user_message']);

/**
 * Keeps a reply's first 50 words on the prompt it answered: the latest prompt in the same
 * conversation or Codex session at or before the reply. A later reply before the next prompt
 * replaces it, so the prompt keeps the final reply, as for Claude's; an earlier one delivered late
 * or again does not. Returns the prompt it was written to, or null when nothing was written.
 */
async function storeReply(tx: TypedClient, reply: ReplyRow): Promise<{ promptId: string; userId: string; source: OpenAiSource; opening: string } | null> {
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
async function takeOverReply(tx: TypedClient, promptId: string, sessionId: string, occurredAt: number): Promise<void> {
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
async function storeActivity(tx: TypedClient, a: ActivityRow, userId: string, stats: OpenAiSyncStats): Promise<void> {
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
async function storeSpend(tx: TypedClient, s: SpendRow, userId: string | null, stats: OpenAiSyncStats): Promise<void> {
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

/**
 * One file, in one transaction. When PostgreSQL refuses a record in it, the file is stored again a
 * record at a time, leaving out only what it refuses, so one record never holds up the log behind it.
 */
async function storeFile(
  client: TypedClient, records: unknown[], floors: { cowork: number; code: number }, stats: OpenAiSyncStats,
  userCache: Map<string, string>, excluded: ReadonlySet<string>,
): Promise<PendingAlert[]> {
  const before = structuredClone(stats);
  try {
    return await storeRecords(client, records, floors, stats, userCache, excluded);
  } catch (err) {
    if (!badRecordReason(err)) throw err;
  }
  Object.assign(stats, before);
  userCache.clear(); // people the undone transaction created no longer exist
  const alerts: PendingAlert[] = [];
  let refused = 0, reason = '';
  // Replies last, in time order, as storeRecords would.
  const replyTime = new Map(records.map(r => [r, interpretReply(r, floors)?.occurredAt ?? 0]));
  for (const record of [...records].sort((a, b) => replyTime.get(a)! - replyTime.get(b)!)) {
    const kept = structuredClone(stats);
    try {
      alerts.push(...await storeRecords(client, [record], floors, stats, userCache, excluded));
    } catch (err) {
      if (!badRecordReason(err)) throw err;
      Object.assign(stats, kept);
      userCache.clear();
      refused++;
      reason = syncErrorText(err);
    }
  }
  if (refused > 0) stats.errors.push(`${refused} ${refused === 1 ? 'record' : 'records'} could not be stored: ${reason}`);
  return alerts;
}

/** Same as the OTel receivers: never awaited inside the sync, never lost silently. */
function raiseAlerts(alerts: PendingAlert[]): void {
  for (const a of alerts) {
    if (a.pii.length > 0) {
      createPiiAlertsWithDedup(a.userId, a.pii, a.text, a.messageId, a.surface, a.via ?? `${OPENAI_SOURCE_LABELS[a.source]} (OpenAI Compliance API)`).catch((e: Error) => {
        console.error('[openai-sync] pii alert error:', e.message);
        void recordPiiAlertFailure(a.surface, a.messageId, e);
      });
    }
    if (a.intent.length > 0) {
      createIntentAlerts(a.userId, a.surface, a.messageId, a.text, a.intent, OPENAI_SOURCE_LABELS[a.source]).catch((e: Error) => {
        console.error('[openai-sync] intent alert error:', e.message);
      });
    }
    if (a.files.length > 0 && (a.source === 'chatgpt_chat' || a.source === 'chatgpt_work')) {
      createFileUploadAlerts(a.userId, a.sessionId, a.files, a.source).catch((e: Error) => {
        console.error('[openai-sync] file upload alert error:', e.message);
      });
    }
  }
}

function readCursors(raw: string): Partial<Record<OpenAiEventType, string>> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const daysSetting = (raw: string, fallback: number): number => {
  const n = parseInt(raw || '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export interface RunOptions {
  /** Gap between downloads; tests pass 0. */
  downloadGapMs?: number;
  filesPerRun?: number;
}

/**
 * One sync run over every log type in SYNCED_TYPES. Each type walks forward
 * from its own cursor; a failure stops that type for this run with its cursor
 * where it was, and the next type still runs.
 */
export async function runOpenAiSync(opts: RunOptions = {}): Promise<OpenAiSyncStats> {
  const stats = emptyStats();
  const apiKey = await getConfigValue('openaiAdminApiKey');
  const workspaceId = (await getConfigValue('openaiWorkspaceId')).trim();
  if (!apiKey || !workspaceId) return stats;

  const client = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  const backfillDays = Math.min(daysSetting(await getConfigValue('openaiBackfillDays'), MAX_BACKFILL_DAYS), MAX_BACKFILL_DAYS);
  // Never bring back what retention has already deleted: the floor is the
  // narrower of the backfill window and each surface's retention window.
  const coworkRetention = daysSetting(await getConfigValue('retentionCoworkDays'), 90);
  const codeRetention = daysSetting(await getConfigValue('retentionCodeDays'), 90);
  const floors = {
    cowork: nowS - Math.min(backfillDays, coworkRetention) * 86400,
    code: nowS - Math.min(backfillDays, codeRetention) * 86400,
  };
  const firstAfter = new Date((nowS - backfillDays * 86400) * 1000).toISOString();
  const gap = opts.downloadGapMs ?? MIN_DOWNLOAD_GAP_MS;
  let budget = opts.filesPerRun ?? DEFAULT_FILES_PER_RUN;
  const cursors = readCursors(await getConfigValue('openaiSyncCursors'));
  const organizationId = (await getConfigValue('openaiOrganizationId')).trim();
  // COSTS is listed by organisation; without an organisation id it is skipped.
  const types = SYNCED_TYPES.filter((t) => t !== 'COSTS' || organizationId);
  const scopeFor = (t: OpenAiEventType): LogScope =>
    t === 'COSTS' ? { kind: 'organization', id: organizationId } : { kind: 'workspace', id: workspaceId };
  const userCache = new Map<string, string>();
  const excluded = await loadExcludedEmails();

  // A run can take minutes, so Remove (or a new key) is honoured between files.
  const keyStillSet = async () => (await getConfigValue('openaiAdminApiKey')) === apiKey;

  types: for (const [index, eventType] of types.entries()) {
    const scope = scopeFor(eventType);
    // Each type gets a fair share of what is left, so a long backfill of one
    // log never holds the others back; a type that needs less leaves the rest
    // to the types after it.
    let share = Math.ceil(budget / (types.length - index));
    let after = cursors[eventType] || firstAfter;
    try {
      while (share > 0) {
        const page = await listLogFiles(apiKey, scope, eventType, after, Math.min(100, share));
        if (page.data.length === 0) break;
        for (const file of page.data) {
          if (share <= 0) break;
          if (stats.files > 0 && gap > 0) await new Promise(r => setTimeout(r, gap));
          if (!(await keyStillSet())) { stats.keyChanged = true; break types; }
          const text = await downloadLogFile(apiKey, scope, file.id);
          const { records, badLines } = parseJsonl(text);
          stats.badLines += badLines;
          const alerts = await storeFile(client, records, floors, stats, userCache, excluded);
          stats.files++;
          budget--;
          share--;
          after = file.end_time;
          raiseAlerts(alerts);
          if (!(await keyStillSet())) { stats.keyChanged = true; break types; }
          cursors[eventType] = after;
          await setConfigValue('openaiSyncCursors', JSON.stringify(cursors));
          // Remove can land between that check and the save. If the key has gone, take the
          // position back out, so a key added later starts again. A new key keeps it, as on save.
          if (!(await keyStillSet())) {
            if (!(await getConfigValue('openaiAdminApiKey'))) await deleteConfigValues(['openaiSyncCursors']);
            stats.keyChanged = true;
            break types;
          }
        }
        if (!page.has_more) break;
      }
    } catch (err) {
      stats.errors.push(`${eventType}: ${syncErrorText(err)}`);
      // A rolled-back file may have created people that no longer exist.
      userCache.clear();
    }
  }
  if (Object.values(stats.prompts).some((n) => n > 0)) await noteFirstTelemetry('openai');
  return stats;
}

/**
 * Writes OpenAI Compliance API files straight into the tables, through the same code
 * as the sync, without fetching anything: the sample data's ChatGPT and Codex
 * activity (scripts/demo/11-chatgpt-codex.ts). Does not record a first OpenAI
 * prompt, so the sample loader can still tell sample rows from real ones.
 */
export async function importOpenAiFiles(files: unknown[][], nowS: number = Math.floor(Date.now() / 1000)): Promise<OpenAiSyncStats> {
  const stats = emptyStats();
  const client = await getTypedClient();
  const floors = { cowork: nowS - 90 * 86400, code: nowS - 90 * 86400 };
  const userCache = new Map<string, string>();
  const excluded = await loadExcludedEmails();
  for (const records of files) {
    raiseAlerts(await storeFile(client, records, floors, stats, userCache, excluded));
    stats.files++;
  }
  return stats;
}
