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
 *     them as a user message. Any user text after that call and equal to its
 *     prompt is dropped; before it, it is the person's own request, which
 *     Claude passed on word for word.
 *  2. Text that Claude's apps add, recognised by how it starts
 *     (BEHIND_THE_SCENES below): CLAUDE.md contents, slash-command wrappers,
 *     skill instructions, conversation summaries, status checks and so on.
 *
 * Rule 2 is a list kept by hand: a new kind of added text in a later Claude
 * release passes as a prompt until it is added here. That is why the sync uses
 * these prompts only where OTel never saw the session (lib/compliance/session-sync.ts):
 * where OTel saw it, OTel's own prompt events decide what counts, less the notes
 * Claude Code writes to itself (lib/otel/claude-notes.ts).
 */
import { CLAUDE_NOTES } from '@/lib/otel/claude-notes';
import type { ComplianceSessionMessage, SessionTextBlock, SessionToolResultBlock, SessionToolUseBlock } from './client';

/** Openings of text that Claude Code or Cowork send in a user turn without the person typing it. */
export const BEHIND_THE_SCENES: readonly RegExp[] = [
  ...CLAUDE_NOTES, // notes about finished helpers and background work, left out of telemetry too
  /^The following is the user's CLAUDE\.md/,
  /^<command-name>/, /^<command-message>/, /^<command-args>/, /^<local-command/,
  /^<bash-input>/, /^<bash-stdout>/, /^<bash-stderr>/,
  /^Describe your most recent action/,
  /^<transcript>/, /^<session>/, /^<conversation>/,
  /^\[SUGGESTION MODE:/,
  /^Caveat: The messages below/,
  /^\[Request interrupted/,
  /^The user stepped away and is coming back/,
  /^Tool loaded\.$/,
  /^quota$/,
  /^Analyze this Claude Code session/,
  /^Analyze this Claude Code usage data/,
  /^You're writing an "At a Glance" summary/,
  /^Base directory for this skill:/,
  /^Current state: \w+ \(for /,
  /^Web page content:/,
  /^\[Image: /, // Claude's note on an image's size; "[Image #1]" is one the person pasted
  /^The user declined to install the Claude in Chrome extension/,
  /^Continue from where you left off\.$/,
  /^This session is being continued from a previous conversation/,
];

/** Words kept from each reply. */
export const REPLY_WORDS = 50;

/** Tool names whose `prompt` argument is a helper agent's instructions. */
const HELPER_TOOLS = new Set(['Agent', 'Task']);

/** A helper agent's instructions, and where in the transcript Claude sent them. */
export interface HelperPrompt { prompt: string; partial: boolean; at: number; once?: boolean; used?: boolean }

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
  /** When that reply was given, epoch seconds. */
  replyAt: number | null;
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
export function helperPrompts(messages: ComplianceSessionMessage[]): HelperPrompt[] {
  const out: HelperPrompt[] = [];
  for (const [at, msg] of messages.entries()) {
    for (const block of msg.content || []) {
      if (block.type !== 'tool_use') continue;
      const h = helperPromptOf(block as SessionToolUseBlock);
      if (h) out.push({ ...h, at });
    }
  }
  return out;
}

function isHelperText(text: string, helpers: Array<{ prompt: string; partial: boolean; once?: boolean; used?: boolean }>): boolean {
  for (const h of helpers) {
    if (h.prompt === text && !h.used) { h.used = h.once; return true; }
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
 * How many of a block's prompts are the conversation so far, sent again.
 *
 * Claude Code's export sometimes repeats the whole conversation with a call:
 * every message in the repeat has the same time, and it starts from the top,
 * with a context message before the first prompt (measured on a real
 * organisation: 62 of 123 prompts were such repeats, all in Claude Code). A
 * person typing the same words again arrives as the new message alone. So a
 * block is a repeat only when it starts with context and its prompts line up
 * with the conversation: from its first prompt, or from a later one through to
 * the latest (after Claude shortened a long conversation).
 */
function repeatedPrompts(startsFromTop: boolean, block: string[], sofar: string[]): { from: number; count: number } {
  if (!startsFromTop || block.length === 0) return { from: 0, count: 0 };
  for (let from = 0; from < sofar.length; from++) {
    let n = 0;
    while (n < block.length && from + n < sofar.length && block[n] === sofar[from + n]) n++;
    if (n > 0 && (from === 0 || from + n === sofar.length)) return { from, count: n };
  }
  return { from: 0, count: 0 };
}

/**
 * The session's turns, in transcript order: each typed prompt with the last
 * text Claude wrote before the next typed prompt (its final reply) and the
 * tools Claude called in between. Messages before the first typed prompt
 * belong to no turn. A conversation the export sends again is read once
 * (repeatedPrompts); the same words typed twice are two turns.
 */
export function buildTurns(messages: ComplianceSessionMessage[]): SessionTurn[] {
  const helpers = helperPrompts(messages);
  // The person's own words passed on to a helper: the helper's copy is dropped, and theirs counts if they type it again.
  for (const h of helpers) h.once = messages.slice(0, h.at).some(m => typedPromptText(m, []) === h.prompt);
  const results = new Map<string, boolean>();
  for (const msg of messages) {
    for (const block of msg.content || []) {
      if (block.type !== 'tool_result') continue;
      const r = block as SessionToolResultBlock;
      if (r.tool_use_id) results.set(r.tool_use_id, !r.is_error);
    }
  }

  type Open = SessionTurn & { replyText: string; replyModel: string | null };
  const turns: Open[] = [];
  const toolIds = new Set<string>();
  // Messages with the same time came from one call.
  for (let start = 0; start < messages.length;) {
    let end = start + 1;
    while (end < messages.length && messages[end].created_at === messages[start].created_at) end++;
    const call = messages.slice(start, end);
    const texts = call.map((m, i) => typedPromptText(m, helpers.filter(h => h.at < start + i)));
    start = end;

    const first = call[0];
    const startsFromTop = first.role === 'user' && !texts[0] && !(first.content || []).some(b => b.type === 'tool_result');
    const repeat = repeatedPrompts(startsFromTop, texts.filter(Boolean), turns.map(t => t.text));

    let current: Open | null = turns.length ? turns[turns.length - 1] : null;
    let prompt = 0;
    // Everything before a repeat's first prompt is old context, not part of the latest turn.
    let old = repeat.count > 0;
    call.forEach((msg, i) => {
      const typed = texts[i];
      if (typed) {
        if (prompt < repeat.count) {
          current = turns[repeat.from + prompt];
          // An earlier turn's reply is already known; only the latest one can still change.
          old = current !== turns[turns.length - 1];
          prompt++;
          return;
        }
        prompt++;
        old = false;
        const occurredAt = Math.floor(Date.parse(msg.created_at) / 1000);
        if (!Number.isFinite(occurredAt)) { current = null; return; }
        // The same words again within a second, before any answer: one prompt sent twice, not typed twice.
        const last = turns[turns.length - 1];
        if (last && last.text === typed && occurredAt - last.occurredAt <= 1 && !last.replyText && last.tools.length === 0) {
          current = last;
          return;
        }
        current = { messageId: msg.id, occurredAt, text: typed, reply: null, replyAt: null, tools: [], replyText: '', replyModel: null };
        turns.push(current);
        return;
      }
      if (old || msg.role !== 'assistant' || !current || msg.provenance || msg.content_unavailable) return;
      const text = textBlocks(msg).trim();
      if (text) { const said = Math.floor(Date.parse(msg.created_at) / 1000); current.replyAt = Number.isFinite(said) ? said : null; current.replyText = text; current.replyModel = msg.model ?? null; }
      for (const block of msg.content || []) {
        if (block.type !== 'tool_use') continue;
        const tu = block as SessionToolUseBlock;
        if (!tu.name || (tu.id && toolIds.has(tu.id))) continue;
        if (tu.id) toolIds.add(tu.id);
        current.tools.push({ name: tu.name, success: tu.id && results.has(tu.id) ? results.get(tu.id)! : null });
      }
    });
  }
  return turns.map(({ replyText, replyModel, ...turn }) => ({ ...turn, reply: replyText ? summariseReply(replyText, replyModel) : null }));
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
