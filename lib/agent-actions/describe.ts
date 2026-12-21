// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Agent actions: what one tool call did, in a form safe to keep. Pure, so
 * every rule is unit-tested.
 *
 * Kept: the shell command as it was run, or the file path, web address or
 * search pattern the tool acted on, and the AI's own one-line reason where it
 * gave one. Never kept: what a file tool read or wrote, command output, or the
 * arguments of a connector call (they can hold a whole email or document),
 * only its name.
 *
 * Commands can carry credentials, so secrets and personal data are masked
 * before anything is cut or stored (lib/agent-actions/mask-command.ts).
 */
import { parseJson } from '@/lib/api/json';
import { maskCommand, maskText, type Masked } from '@/lib/agent-actions/mask-command';

/** Long enough that a search finds what came last in a long command. */
export const COMMAND_CHARS = 4000;
export const REASON_CHARS = 300;
function parse(raw: unknown): Record<string, unknown> | null {
  let v: unknown = raw;
  if (typeof v === 'string') { try { v = parseJson(v); } catch { return null; } }
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}
const str = (v: unknown): string | null => {
  if (Array.isArray(v)) {
    // Codex sends a command as its words. ["bash", "-lc", script] is the script; elsewhere a word with spaces keeps its quotes.
    const parts = v.filter((x): x is string => typeof x === 'string');
    const script = parts.length === 3 && /^-l?c$/.test(parts[1]);
    return parts.length ? parts.map((p, i) => (/\s/.test(p) && !(script && i === 2) ? `'${p.replace(/'/g, `'\\''`)}'` : p)).join(' ') : null;
  }
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** Keys that say what a tool acted on, most telling first. Nothing else in the arguments is read. */
const COMMAND_KEYS = ['full_command', 'bash_command', 'command', 'cmd'] as const;
const TARGET_KEYS = [...COMMAND_KEYS, 'file_path', 'notebook_path', 'path', 'url', 'pattern'] as const;

/** The files an apply_patch call names. Its input is the patch, which is the files' contents. */
function patchedFiles(patch: string): string | null {
  const files = [...patch.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map(m => m[1].trim());
  return files.length ? [...new Set(files)].join(', ') : null;
}

export interface DescribedAction {
  command: string | null;
  reason: string | null;
  /** What was hidden: the personal-data types found, and "secret". Null when nothing was. */
  hidden: string | null;
}

/** Pure: what a tool call acted on and why, masked and cut. `connector` calls keep neither. `tool` says how to read a plain-text input. */
export function describeAction(input: { tool?: string; parameters?: unknown; toolInput?: unknown; connector?: boolean }): DescribedAction {
  if (input.connector) return { command: null, reason: null, hidden: null };
  const params = parse(input.parameters);
  const args = parse(input.toolInput);
  let target: string | null = null;
  let isCommand = false;
  if (input.tool === 'apply_patch') {
    target = patchedFiles([args?.input, args?.patch, input.toolInput].find((x): x is string => typeof x === 'string') ?? '');
  } else {
    for (const src of [params, args]) {
      if (!src || target) continue;
      for (const k of TARGET_KEYS) { target = str(src[k]); if (target) { isCommand = (COMMAND_KEYS as readonly string[]).includes(k); break; } }
    }
    // Codex can send a shell call's input as a plain string, not an object. Any other tool's could be a file's contents.
    if (!target && !args && typeof input.toolInput === 'string' && isShellTool(input.tool ?? '') && !/^\s*[[{]/.test(input.toolInput)) { target = str(input.toolInput); isCommand = true; }
    // A command that carries a patch is one too.
    if (isCommand && target && /\bapply_patch\b/.test(target) && target.includes('*** Begin Patch')) { target = patchedFiles(target); isCommand = false; }
  }
  const why = str(params?.description) ?? str(args?.description) ?? str(args?.justification);
  const found = new Set<string>();
  const clean = (m: Masked | null, max: number): string | null => {
    if (!m) return null;
    if (m.secret) found.add('secret');
    for (const type of m.personal) found.add(type);
    return m.text.length > max ? `${m.text.slice(0, max - 1).trimEnd()}\u2026` : m.text;
  };
  const command = clean(target ? (isCommand ? maskCommand(target) : maskText(target)) : null, COMMAND_CHARS);
  const reason = clean(why ? maskText(why) : null, REASON_CHARS);
  return { command, reason, hidden: found.size ? [...found].sort().join(',') : null };
}

/** `started`: allowed to run, but no result has arrived (still running, or the session was cut off). */
export type ActionOutcome = 'started' | 'succeeded' | 'failed' | 'refused';

/** What each tool does, in words. Tools not listed show the name they sent. */
const TOOL_WORDS: Record<string, string> = {
  Bash: 'Ran a command', PowerShell: 'Ran a command', shell: 'Ran a command', exec_command: 'Ran a command', local_shell: 'Ran a command',
  Read: 'Read a file', read_file: 'Read a file', Write: 'Wrote a file', write_file: 'Wrote a file',
  Edit: 'Edited a file', MultiEdit: 'Edited a file', NotebookEdit: 'Edited a file', apply_patch: 'Edited a file',
  Glob: 'Looked for files', Grep: 'Searched files', LS: 'Looked for files', WebFetch: 'Opened a web page', WebSearch: 'Searched the web',
  Task: 'Started a helper agent', Agent: 'Started a helper agent',
};
export function toolWords(tool: string, connector: string | null): string {
  if (connector) return `Used ${connector}`;
  return TOOL_WORDS[tool] ?? tool;
}
export const isShellTool = (tool: string): boolean => TOOL_WORDS[tool] === 'Ran a command';
