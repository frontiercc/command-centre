// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Decides what a record becomes: a prompt, a reply, a skill or connector use, or a Codex action.
import { isPlainEmail } from '@/lib/email/address';
import type { OpenAiSource } from '../sources';
import { type Envelope, type ConversationMessageRecord, toSeconds, type CodexLogRecord } from './records';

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
