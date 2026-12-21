// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Agent actions: what is kept from a tool call (lib/agent-actions/describe.ts; what is hidden in it
// is test/agent-actions-mask.test.ts), and how a Claude OTel event becomes one (from-otel.ts).
import { describe, it, expect } from 'vitest';
import { COMMAND_CHARS, describeAction, toolWords } from '@/lib/agent-actions/describe';
import { otelAction } from '@/lib/agent-actions/from-otel';

describe('describeAction', () => {
  it('keeps the command and the stated reason, masked before they are cut', () => {
    const long = `echo ${'word '.repeat(COMMAND_CHARS / 5 - 8)}--password Hunter2Secret99 and more words after it`;
    const d = describeAction({ parameters: JSON.stringify({ full_command: long, description: 'Rotate the key' }) });
    expect(d.command!.length).toBeLessThanOrEqual(COMMAND_CHARS);
    expect(d.command).not.toContain('Hunter2');
    expect(d.reason).toBe('Rotate the key');
    expect(d.hidden).toBe('secret');
  });
  it('keeps only a file path from a file tool, never its content', () => {
    const d = describeAction({ toolInput: JSON.stringify({ file_path: 'src/a.ts', content: 'TOP SECRET TEXT', old_string: 'x', new_string: 'y' }) });
    expect(d).toEqual({ command: 'src/a.ts', reason: null, hidden: null });
  });
  it('keeps nothing of a connector call\u2019s arguments', () => {
    expect(describeAction({ connector: true, parameters: '{"command":"x"}', toolInput: '{"body":"Dear Ann"}' })).toEqual({ command: null, reason: null, hidden: null });
  });
  it('ignores arguments it does not know, so free text is never stored', () => {
    expect(describeAction({ toolInput: JSON.stringify({ prompt: 'write to Ann', body: 'x' }) }).command).toBeNull();
    expect(describeAction({ toolInput: '{"command": "npm te' }).command).toBeNull();
  });
  it('reads Codex\u2019s command list', () => {
    expect(describeAction({ toolInput: JSON.stringify({ command: ['bash', '-lc', 'rm -rf build'] }) }).command).toBe('bash -lc rm -rf build');
  });
  it('hides a password split across Codex\u2019s command list', () => {
    expect(describeAction({ toolInput: JSON.stringify({ command: ['curl', '-u', 'admin:my Hunter2Secret99', 'https://x.io'] }) }).command).toBe("curl -u 'admin:[hidden]' https://x.io");
    expect(describeAction({ toolInput: JSON.stringify({ command: ['bash', '-lc', 'mysql -pHunter2Secret99 orders'] }) }).command).toBe('bash -lc mysql -p[hidden] orders');
  });
  it('keeps only the file names of a patch, however it is sent', () => {
    const patch = '*** Begin Patch\n*** Update File: hr/salaries.csv\n+Ann Smith,142000\n*** Add File: hr/new.md\n+x\n*** End Patch';
    for (const toolInput of [patch, JSON.stringify({ input: patch })]) {
      expect(describeAction({ tool: 'apply_patch', toolInput })).toEqual({ command: 'hr/salaries.csv, hr/new.md', reason: null, hidden: null });
    }
    expect(describeAction({ tool: 'shell', toolInput: JSON.stringify({ command: ['apply_patch', patch] }) }).command).toBe('hr/salaries.csv, hr/new.md');
  });
  it('reads a plain-text input only from a tool that runs commands', () => {
    expect(describeAction({ tool: 'shell', toolInput: 'ls -la' }).command).toBe('ls -la');
    expect(describeAction({ tool: 'write_file', toolInput: 'Dear Ann, about your notice period' }).command).toBeNull();
  });
});

describe('otelAction', () => {
  const make = (event: 'tool_result' | 'tool_decision', a: Record<string, string>, r: Record<string, string> = {}) => otelAction({
    event, attr: k => a[k], resource: k => r[k], surface: 'code', userId: 'u', sessionId: 's', promptId: 'p', occurredAt: 1, eventKey: 'k', service: 'claude-code',
  });
  it('records a tool that ran, with its machine and who allowed it', () => {
    expect(make('tool_result', { tool_name: 'Bash', tool_use_id: 't1', success: 'false', decision_source: 'user_temporary' }, { 'host.name': 'LAPTOP-7' }))
      .toMatchObject({ id: 'claude:t1', outcome: 'failed', decidedBy: 'user_temporary', machineName: 'LAPTOP-7' });
  });
  it('reads who decided from the decision: refused, or allowed and started', () => {
    expect(make('tool_decision', { tool_name: 'Bash', tool_use_id: 't2', decision: 'reject', source: 'user_reject' })).toMatchObject({ outcome: 'refused', decidedBy: 'user_reject' });
    expect(make('tool_decision', { tool_name: 'Bash', tool_use_id: 't2', decision: 'accept', source: 'config' })).toMatchObject({ id: 'claude:t2', outcome: 'started', decidedBy: 'config' });
  });
  it('reads a refusal from the result too, and counts a call with no id once', () => {
    expect(make('tool_result', { tool_name: 'Bash', tool_use_id: 't3', success: 'false', decision_type: 'reject' })).toMatchObject({ outcome: 'refused' });
    expect(make('tool_decision', { tool_name: 'Bash', decision: 'accept', source: 'config' })).toBeNull();
    expect(make('tool_result', { tool_name: 'Bash', success: 'true' })).toMatchObject({ outcome: 'succeeded' });
    expect(make('tool_decision', { tool_name: 'Bash', decision: 'reject' })).toMatchObject({ outcome: 'refused' });
  });
  it('names the connector and its tool, never a bare id', () => {
    const uuid = '1a59c906-04da-521d-bda7-7f71b9f9e01c';
    expect(make('tool_result', { tool_name: 'mcp__linear__create_issue' })).toMatchObject({ connector: 'linear', toolName: 'create_issue' });
    expect(make('tool_result', { tool_name: 'mcp_tool', mcp_server_scope: 'user', tool_parameters: JSON.stringify({ mcp_server_name: uuid, mcp_tool_name: 'send' }) })).toMatchObject({ connector: 'a connector', toolName: 'send' });
  });
  it('says what a tool did in words', () => {
    expect(toolWords('Bash', null)).toBe('Ran a command');
    expect(toolWords('create_issue', 'linear')).toBe('Used linear');
    expect(toolWords('NewTool', null)).toBe('NewTool');
  });
});
