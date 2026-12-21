// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// lib/compliance/session-turns.ts: which user-role messages in a Compliance API
// session a person typed, each prompt's turn (Claude's final reply and the
// tools it called), and the 50-word reply summary. Pure, no database.
import { describe, it, expect } from 'vitest';
import {
  buildTurns, claudeCodeSessionIdHint, connectorOf, helperPromptOf, isBehindTheScenes,
  stripReminders, summariseReply, typedPromptText, REPLY_WORDS,
} from '@/lib/compliance/session-turns';
import type { ComplianceSessionMessage } from '@/lib/compliance/client';

let n = 0;
const at = (s: number) => new Date(Date.UTC(2026, 11, 1, 9, 0, s)).toISOString();
const user = (text: string, extra: Partial<ComplianceSessionMessage> = {}): ComplianceSessionMessage =>
  ({ id: `u${++n}`, role: 'user', created_at: at(n), model: null, provenance: null, content: [{ type: 'text', text }], ...extra });
const assistant = (blocks: ComplianceSessionMessage['content'], model = 'claude-sonnet-5'): ComplianceSessionMessage =>
  ({ id: `a${++n}`, role: 'assistant', created_at: at(n), model, provenance: null, content: blocks });
const toolResult = (toolUseId: string, isError = false): ComplianceSessionMessage =>
  ({ id: `r${++n}`, role: 'user', created_at: at(n), model: null, provenance: null, content: [{ type: 'tool_result', tool_use_id: toolUseId, name: 'x', is_error: isError }] });

describe('typed prompts', () => {
  it('removes <system-reminder> blocks, closed or not', () => {
    expect(stripReminders('<system-reminder>tz</system-reminder>\nfix the build')).toBe('fix the build');
    expect(stripReminders('fix it <system-reminder>never closed')).toBe('fix it');
  });

  it('recognises text Claude Code and Cowork add themselves', () => {
    for (const t of [
      "The following is the user's CLAUDE.md file",
      '<command-name>/insights</command-name>',
      'quota',
      'Analyze this Claude Code session and extract structured facets',
      'Base directory for this skill: /root/.claude/plugins/x',
      'Current state: working (for 1m) Tool calls so far: 3',
      'Web page content:\n---',
      '[Image: original 1200x800]',
      'This session is being continued from a previous conversation that ran out of context.',
      '<bash-input>ls</bash-input>',
    ]) expect(isBehindTheScenes(t), t).toBe(true);
    expect(isBehindTheScenes('quota for the sales team, please')).toBe(false);
    expect(isBehindTheScenes('Continue the analysis from yesterday')).toBe(false);
  });

  it('drops a helper agent instructions that Claude wrote into its own Agent call', () => {
    const helper = 'Search the repo for every caller of parseInvoice and report file paths.';
    const msgs = [
      user('find who calls parseInvoice'),
      assistant([{ type: 'tool_use', id: 'tu1', name: 'Agent', input: JSON.stringify({ description: 'search', prompt: helper }) }]),
      user(helper),
    ];
    const turns = buildTurns(msgs);
    expect(turns.map(t => t.text)).toEqual(['find who calls parseInvoice']);
  });

  it('reads a cut-off Agent input up to the cut and drops text that starts with it', () => {
    const long = 'Review the following migration plan in detail and list every risk you find. '.repeat(3);
    const input = JSON.stringify({ prompt: long }).slice(0, 120); // cut mid-string: not valid JSON
    const h = helperPromptOf({ type: 'tool_use', name: 'Task', input, truncated: true });
    expect(h?.partial).toBe(true);
    expect(long.startsWith(h!.prompt)).toBe(true);
    const msgs = [user('plan the migration'), assistant([{ type: 'tool_use', id: 't', name: 'Task', input, truncated: true }]), user(long.trim())];
    expect(buildTurns(msgs).map(t => t.text)).toEqual(['plan the migration']);
  });

  it('skips unavailable content, provenance, withheld app notes and tool results', () => {
    expect(typedPromptText(user('x', { provenance: { type: 'content_unavailable', reason: 'not_captured' } }), [])).toBe('');
    expect(typedPromptText(user('x', { content_unavailable: true }), [])).toBe('');
    expect(typedPromptText({ ...user(''), content: [{ type: 'text', text: '', added_as_context: true }] }, [])).toBe('');
    expect(typedPromptText(toolResult('t1'), [])).toBe('');
    expect(typedPromptText(user('<system-reminder>only a reminder</system-reminder>'), [])).toBe('');
  });
});

describe('turns', () => {
  it('pairs each prompt with the last text Claude wrote before the next prompt, and its tools', () => {
    const msgs = [
      user('first ask'),
      assistant([{ type: 'text', text: 'Looking now.' }, { type: 'tool_use', id: 'b1', name: 'Bash', input: '{"command":"ls"}' }]),
      toolResult('b1'),
      assistant([{ type: 'tool_use', id: 'm1', name: 'mcp__github__create_issue', input: '{}' }]),
      toolResult('m1', true),
      assistant([{ type: 'text', text: 'Done: ```js\nx()\n```' }], 'claude-opus-5-5'),
      user('second ask'),
      assistant([{ type: 'text', text: 'Sure.' }]),
    ];
    const [a, b] = buildTurns(msgs);
    expect(a.text).toBe('first ask');
    expect(a.reply).toEqual({ opening: 'Done: ```js x() ```', words: 4, hasCode: true, model: 'claude-opus-5-5' });
    expect(a.tools).toEqual([{ name: 'Bash', success: true }, { name: 'mcp__github__create_issue', success: false }]);
    expect(b.reply?.opening).toBe('Sure.');
    expect(b.tools).toEqual([]);
  });

  const says = (t: string) => assistant([{ type: 'text', text: t }]);
  const reminder = () => user('<system-reminder>context</system-reminder>');
  /** One call: every message in it carries the same time, as Claude Code's export sends them. */
  const call = (...msgs: ComplianceSessionMessage[]) => msgs.map(m => ({ ...m, created_at: msgs[0].created_at }));
  const read = (msgs: ComplianceSessionMessage[]) => buildTurns(msgs).map(t => [t.text, t.reply?.opening ?? null]);

  it('keeps the same words typed twice, each with its own reply', () => {
    expect(read([
      user('Delete the old logs?'), says('Shall I go ahead?'), user('yes'), says('Deleted. Restart the server too?'), user('yes'), says('Restarted.'),
    ])).toEqual([['Delete the old logs?', 'Shall I go ahead?'], ['yes', 'Deleted. Restart the server too?'], ['yes', 'Restarted.']]);
    // Straight after each other, and the very first prompt typed again.
    expect(read([user('continue'), says('one'), user('continue'), says('two')])).toEqual([['continue', 'one'], ['continue', 'two']]);
  });

  it('reads a conversation Claude Code sends again only once, and keeps what is new at its end', () => {
    const msgs = [
      ...call(reminder(), user('A'), says('a1')),
      ...call(reminder(), user('A'), says('a1'), user('B'), says('b1')),
      ...call(reminder(), user('A'), says('a1'), user('B'), says('b1')),
      ...call(reminder(), user('A'), says('a1'), user('B'), says('b1'), user('C'), says('c1')),
    ];
    expect(read(msgs)).toEqual([['A', 'a1'], ['B', 'b1'], ['C', 'c1']]);
  });

  it('keeps words typed twice when the whole conversation is sent again', () => {
    const msgs = [
      ...call(reminder(), user('A'), says('a1'), user('yes'), says('y1')),
      ...call(reminder(), user('A'), says('a1'), user('yes'), says('y1'), user('B'), says('b1'), user('yes'), says('y2')),
      ...call(reminder(), user('A'), says('a1'), user('yes'), says('y1'), user('B'), says('b1'), user('yes'), says('y2')),
    ];
    expect(read(msgs)).toEqual([['A', 'a1'], ['yes', 'y1'], ['B', 'b1'], ['yes', 'y2']]);
  });

  it('recognises a repeat that starts later, after a long conversation was shortened', () => {
    const msgs = [
      ...call(reminder(), user('A'), says('a1')), ...call(user('B'), says('b1')), ...call(user('C'), says('c1')),
      ...call(user('This session is being continued from a previous conversation that ran out of context.'), user('B'), says('b1'), user('C'), says('c1'), user('D'), says('d1')),
    ];
    expect(read(msgs)).toEqual([['A', 'a1'], ['B', 'b1'], ['C', 'c1'], ['D', 'd1']]);
  });

  it('reads a prompt sent twice within a second, before any answer, once', () => {
    const [first, second] = [user('build it'), user('build it')];
    expect(read([first, { ...second, created_at: first.created_at }, says('built')])).toEqual([['build it', 'built']]);
    // Longer apart, it was typed twice.
    expect(read([{ ...first, created_at: at(0) }, { ...second, created_at: at(30) }, says('built')])).toEqual([['build it', null], ['build it', 'built']]);
  });

  it('counts a tool call once when its conversation is sent again', () => {
    const use = () => assistant([{ type: 'tool_use', id: 'same-tool', name: 'Bash', input: '{}' }]);
    const msgs = [...call(reminder(), user('A'), use()), ...call(reminder(), user('A'), use(), says('done'))];
    expect(buildTurns(msgs)[0].tools).toHaveLength(1);
    expect(read(msgs)).toEqual([['A', 'done']]);
  });

  it('ignores client-asserted assistant history', () => {
    const msgs = [user('ask'), assistant([{ type: 'text', text: 'real' }]), { ...assistant([{ type: 'text', text: 'asserted' }]), provenance: { type: 'client_asserted' } }];
    expect(buildTurns(msgs)[0].reply?.opening).toBe('real');
  });
});

describe('reply summary', () => {
  it('keeps the first 50 words and counts them all', () => {
    const text = Array.from({ length: 80 }, (_, i) => `w${i}`).join(' ');
    const r = summariseReply(text, 'm')!;
    expect(r.opening.split(' ')).toHaveLength(REPLY_WORDS);
    expect(r.words).toBe(80);
    expect(r.hasCode).toBe(false);
    expect(summariseReply('   ', null)).toBeNull();
  });

  it('removes Markdown bold markers', () => {
    const r = summariseReply('- **Claude API details:** models and pricing. **Testing:**', 'm')!;
    expect(r.opening).toBe('- Claude API details: models and pricing. Testing:');
    expect(r.words).toBe(8);
  });
});

describe('helpers', () => {
  it('reads the Claude Code session id hint from a local session id, or null', () => {
    const sid = '0c9c6b7e-8f43-4f3e-9d0a-1b2c3d4e5f60';
    const id = 'clls_' + Buffer.from(JSON.stringify({ s: sid, p: 'x' })).toString('base64url');
    expect(claudeCodeSessionIdHint(id)).toBe(sid);
    expect(claudeCodeSessionIdHint('clls_notbase64json')).toBeNull();
    expect(claudeCodeSessionIdHint('cse_abc')).toBeNull();
  });

  it('names a connector from an mcp__ tool name', () => {
    expect(connectorOf('mcp__salesforce__query')).toEqual({ server: 'salesforce', tool: 'query' });
    expect(connectorOf('Bash')).toBeNull();
  });
});
