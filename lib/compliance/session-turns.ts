// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Turns a Compliance API session transcript (Claude Cowork or Claude Code) into
 * the prompts a person typed, each with the opening of Claude's reply and the
 * tools Claude used. Pure: no database, no network.
 *
 * Anthropic's export marks no message as typed by a person: a user-role message
 * is "content the client sent in a user turn, not necessarily written by a
 * person" (Compliance API docs, provenance). Claude Code and Cowork send several
 * kinds of text in user turns themselves. Two rules remove them:
 *
 *  1. A helper agent's instructions. Claude writes them as the `prompt` of its
 *     own Agent (or Task) tool call, and the helper's transcript then carries
 *     them as a user message. Any user text equal to such a prompt is dropped.
 *  2. Text that Claude's apps add, recognised by how it starts
 *     (BEHIND_THE_SCENES below): CLAUDE.md contents, slash-command wrappers,
 *     skill instructions, conversation summaries, status checks and so on.
 *
 * Rule 2 is a list kept by hand: a new kind of added text in a later Claude
 * release passes as a prompt until it is added here. That is why the sync uses
 * these prompts only where OTel never saw the session (lib/compliance/session-sync.ts):
 * where OTel saw it, OTel's own prompt events, which Claude Code sends only when
 * a person submits a prompt, decide what counts.
 */
import type { ComplianceSessionMessage, SessionTextBlock, SessionToolResultBlock, SessionToolUseBlock } from './client';

/** Openings of text that Claude Code or Cowork send in a user turn without the person typing it. */
export const BEHIND_THE_SCENES: readonly RegExp[] = [
  /^The following is the user's CLAUDE\.md/,
  /^<command-name>/, /^<command-message>/, /^<command-args>/, /^<local-command/,
  /^<bash-input>/, /^<bash-stdout>/, /^<bash-stderr>/,
  /^Describe your most recent action/,
  /^<transcript>/, /^<session>/, /^<conversation>/,
  /^\[SUGGESTION MODE:/,
  /^<task-notification>/,
  /^Caveat: The messages below/,
  /^\[Request interrupted/,
  /^\[SYSTEM NOTIFICATION - NOT USER INPUT\]/,
  /^The user stepped away and is coming back/,
  /^Tool loaded\.$/,
  /^quota$/,
  /^Analyze this Claude Code session/,
  /^Analyze this Claude Code usage data/,
  /^You're writing an "At a Glance" summary/,
  /^Base directory for this skill:/,
  /^Current state: \w+ \(for /,
  /^Web page content:/,
  /^\[Image[:#\s]/,
  /^The user declined to install the Claude in Chrome extension/,
  /^Continue from where you left off\.$/,
  /^This session is being continued from a previous conversation/,
];

/** Words kept from each reply. */
export const REPLY_WORDS = 50;

/** Tool names whose `prompt` argument is a helper agent's instructions. */
const HELPER_TOOLS = new Set(['Agent', 'Task']);

export interface ReplySummary {
  /** The reply's first REPLY_WORDS words. */
  opening: string;
  /** Words in the whole reply. */
  words: number;
  hasCode: boolean;
  model: string | null;
}

export interface SessionToolUse {
  name: string;
  /** False when the tool reported an error; null when no result was seen. */
  success: boolean | null;
}

export interface SessionTurn {
  /** The Compliance API id of the prompt's message. */
  messageId: string;
  /** Epoch seconds. */
  occurredAt: number;
  text: string;
  reply: ReplySummary | null;
  tools: SessionToolUse[];
}

function textBlocks(msg: ComplianceSessionMessage): string {
  return (msg.content || [])
    .filter((b): b is SessionTextBlock => b.type === 'text')
    .filter(b => !b.added_as_context)
    .map(b => b.text ?? '')
    .filter(t => t.length > 0)
    .join('\n');
}

/** Removes the <system-reminder> blocks Claude adds to a user turn. */
export function stripReminders(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<system-reminder>[\s\S]*$/, '') // an unclosed reminder runs to the end
    .trim();
}

export function isBehindTheScenes(text: string): boolean {
  return BEHIND_THE_SCENES.some(re => re.test(text));
}

/**
 * A helper agent's instructions from one Agent/Task tool call's input (a
 * JSON-encoded string). A cut-off input is not valid JSON, so its `prompt`
 * is read up to the cut; the result is then only a prefix.
 */
export function helperPromptOf(block: SessionToolUseBlock): { prompt: string; partial: boolean } | null {
  if (!block.name || !HELPER_TOOLS.has(block.name) || typeof block.input !== 'string') return null;
  try {
    const parsed = JSON.parse(block.input) as { prompt?: unknown };
    return typeof parsed.prompt === 'string' && parsed.prompt.trim() ? { prompt: parsed.prompt.trim(), partial: false } : null;
  } catch {
    const m = /"prompt"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(block.input);
    if (!m) return null;
    let raw = m[1].replace(/\\u[0-9a-fA-F]{0,3}$|\\$/, ''); // drop an escape cut in half
    try { raw = JSON.parse(`"${raw}"`); } catch { return null; }
    const prompt = raw.trim();
    return prompt ? { prompt, partial: true } : null;
  }
}

/** Every helper agent's instructions in the session. */
export function helperPrompts(messages: ComplianceSessionMessage[]): Array<{ prompt: string; partial: boolean }> {
  const out: Array<{ prompt: string; partial: boolean }> = [];
  for (const msg of messages) {
    for (const block of msg.content || []) {
      if (block.type !== 'tool_use') continue;
      const h = helperPromptOf(block as SessionToolUseBlock);
      if (h) out.push(h);
    }
  }
  return out;
}

function isHelperText(text: string, helpers: Array<{ prompt: string; partial: boolean }>): boolean {
  for (const h of helpers) {
    if (h.prompt === text) return true;
    // A cut-off input gives only the start of the instructions.
    if (h.partial && h.prompt.length >= 40 && text.startsWith(h.prompt)) return true;
  }
  return false;
}

/** The words a person typed in one user message, or '' when it holds none. */
export function typedPromptText(msg: ComplianceSessionMessage, helpers: Array<{ prompt: string; partial: boolean }>): string {
  if (msg.role !== 'user' || msg.provenance || msg.content_unavailable) return '';
  const text = stripReminders(textBlocks(msg));
  if (!text || isBehindTheScenes(text) || isHelperText(text, helpers)) return '';
  return text;
}

/** The first REPLY_WORDS words of a reply, its word count and whether it holds a code block. Markdown bold markers (**) are removed. */
export function summariseReply(text: string, model: string | null): ReplySummary | null {
  const words = text.replace(/\*\*/g, '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return {
    opening: words.slice(0, REPLY_WORDS).join(' '),
    words: words.length,
    hasCode: /```/.test(text),
    model: model ?? null,
  };
}

/** Claude's tool names: `mcp__<server>__<tool>` names a connector. */
export function connectorOf(toolName: string): { server: string; tool: string } | null {
  const m = /^mcp__(.+?)__(.+)$/.exec(toolName);
  return m ? { server: m[1], tool: m[2] } : null;
}

/**
 * The session's turns, in transcript order: each typed prompt with the last
 * text Claude wrote before the next typed prompt (its final reply) and the
 * tools Claude called in between. Messages before the first typed prompt
 * belong to no turn. Repeated identical prompts in one session (the same text
 * sent again by the app) keep only the first.
 */
export function buildTurns(messages: ComplianceSessionMessage[]): SessionTurn[] {
  const helpers = helperPrompts(messages);
  const results = new Map<string, boolean>();
  for (const msg of messages) {
    for (const block of msg.content || []) {
      if (block.type !== 'tool_result') continue;
      const r = block as SessionToolResultBlock;
      if (r.tool_use_id) results.set(r.tool_use_id, !r.is_error);
    }
  }

  const turns: SessionTurn[] = [];
  const seen = new Set<string>();
  let current: (SessionTurn & { replyText: string; replyModel: string | null }) | null = null;
  const close = () => {
    if (!current) return;
    const { replyText, replyModel, ...turn } = current;
    turns.push({ ...turn, reply: replyText ? summariseReply(replyText, replyModel) : null });
    current = null;
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      const text = typedPromptText(msg, helpers);
      if (!text || seen.has(text)) continue;
      seen.add(text);
      close();
      const occurredAt = Math.floor(Date.parse(msg.created_at) / 1000);
      if (!Number.isFinite(occurredAt)) continue;
      current = { messageId: msg.id, occurredAt, text, reply: null, tools: [], replyText: '', replyModel: null };
      continue;
    }
    if (msg.role !== 'assistant' || !current || msg.provenance || msg.content_unavailable) continue;
    const text = textBlocks(msg).trim();
    if (text) { current.replyText = text; current.replyModel = msg.model ?? null; }
    for (const block of msg.content || []) {
      if (block.type !== 'tool_use') continue;
      const tu = block as SessionToolUseBlock;
      if (!tu.name) continue;
      current.tools.push({ name: tu.name, success: tu.id && results.has(tu.id) ? results.get(tu.id)! : null });
    }
  }
  close();
  return turns;
}

/**
 * The Claude Code session id inside a local session id. Anthropic calls the id
 * opaque, so this is a hint only: today it is a prefix and base64url JSON whose
 * `s` is the session id Claude Code also sends over OTel. null when it no
 * longer decodes that way.
 */
export function claudeCodeSessionIdHint(localSessionId: string): string | null {
  const m = /^[a-z]+_(.+)$/.exec(localSessionId);
  if (!m) return null;
  try {
    const decoded = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8')) as { s?: unknown };
    return typeof decoded.s === 'string' && /^[0-9a-f-]{36}$/i.test(decoded.s) ? decoded.s : null;
  } catch {
    return null;
  }
}
