// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Agent actions end to end on Postgres: Claude Code, Claude Cowork and Codex tool calls recorded
// only while the admin switch is on, masked, found by the Audit Log search with the prompt that led
// to them, limited to a manager's own department, and removed by retention.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
let setConfigValue: typeof import('@/lib/config').setConfigValue;
let search: typeof import('@/lib/agent-actions/search').searchAgentActions;
let ingestCode: (p: unknown) => Promise<{ errors: string[] }>;
let ingestCowork: (p: unknown) => Promise<{ errors: string[] }>;

const NOW = Math.floor(Date.now() / 1000);
const WINDOW = { fromS: NOW - 86_400, toS: NOW + 60 };
const kv = (o: Record<string, string>) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }));
/** One export request for one person, `secondsAgo` before now. */
const payload = (service: string, email: string, records: Array<{ ago: number } & Record<string, string | number>>, resource: Record<string, string> = {}) => ({
  resourceLogs: [{
    resource: { attributes: kv({ 'service.name': service, ...resource }) },
    scopeLogs: [{ logRecords: records.map(({ ago, ...a }) => ({
      timeUnixNano: `${NOW - ago}000000000`,
      attributes: kv({ 'user.email': email, 'user.id': `inst-${email}`, ...Object.fromEntries(Object.entries(a).map(([k, v]) => [k, String(v)])) }),
    })) }],
  }],
});
const drop = (id: string, extra: Record<string, string> = {}) => ({
  ago: 100, 'event.name': 'tool_result', 'session.id': 's1', 'prompt.id': 'p1', tool_name: 'Bash', tool_use_id: id, success: 'true', decision_source: 'user_temporary',
  tool_parameters: JSON.stringify({ full_command: 'PGPASSWORD=Hunter2Secret99 psql -h 10.0.1.5 -c "DROP TABLE orders"', description: 'Remove the old orders table' }), ...extra,
});

beforeAll(async () => {
  const { createTestDatabase } = await import('./helpers/db');
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ setConfigValue } = await import('@/lib/config'));
  ({ searchAgentActions: search } = await import('@/lib/agent-actions/search'));
  const code = await import('@/lib/otel/code-receiver');
  const cowork = await import('@/lib/otel/cowork-receiver');
  ingestCode = Object.values(code).find(f => typeof f === 'function' && /ingest|process/i.test(f.name)) as never;
  ingestCowork = Object.values(cowork).find(f => typeof f === 'function' && /ingest|process/i.test(f.name)) as never;
}, 120_000);
afterAll(async () => { if (cleanup) await cleanup(); });
beforeEach(async () => {
  await sql.exec('DELETE FROM agent_actions; DELETE FROM otel_ingested_events; DELETE FROM cowork_messages;');
  await setConfigValue('agentActionsEnabled', 'true');
});

describe('agent actions', () => {
  it('records nothing while the switch is off', async () => {
    await setConfigValue('agentActionsEnabled', 'false');
    expect((await ingestCode(payload('claude-code', 'james@acme.example', [drop('t0')]))).errors).toEqual([]);
    expect((await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_actions'))!.n).toBe(0);
  });

  it('answers who ran what, where and why, with the password hidden', async () => {
    await ingestCode(payload('claude-code', 'james@acme.example', [
      { ago: 200, 'event.name': 'user_prompt', 'session.id': 's1', 'prompt.id': 'p1', prompt: 'Clean up the test tables' },
      drop('t1'),
      { ago: 90, 'event.name': 'tool_decision', 'session.id': 's1', 'prompt.id': 'p1', tool_name: 'Bash', tool_use_id: 't2', decision: 'reject', source: 'user_reject', tool_parameters: JSON.stringify({ full_command: 'rm -rf /var/backups' }) },
    ], { 'host.name': 'LAPTOP-7' }));
    // The same delivery again changes nothing.
    await ingestCode(payload('claude-code', 'james@acme.example', [drop('t1')]));

    const { sessions } = await search({ ...WINDOW, command: 'drop table' });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ person: 'James', tool: 'Claude Code', machineName: 'LAPTOP-7' });
    expect(sessions[0].steps).toHaveLength(1);
    expect(sessions[0].steps[0]).toMatchObject({ reason: 'Remove the old orders table', outcome: 'succeeded', prompt: 'Clean up the test tables', hidden: 'secret' });
    expect(sessions[0].steps[0].command).toContain('-h 10.0.1.5');
    expect(JSON.stringify(await sql.all('SELECT * FROM agent_actions'))).not.toContain('Hunter2');

    // Found by server address, by machine, and by what was refused.
    expect((await search({ ...WINDOW, machine: '10.0.1.5' })).sessions[0].steps).toHaveLength(1);
    expect((await search({ ...WINDOW, machine: 'laptop-7' })).sessions[0].steps).toHaveLength(2);
    expect((await search({ ...WINDOW, problemsOnly: true })).sessions[0].steps[0]).toMatchObject({ outcome: 'refused', command: 'rm -rf /var/backups' });
    expect((await search({ ...WINDOW, command: 'drop_table' })).sessions).toHaveLength(0);
  });

  // The shape a real Claude Code 2.1 session sends: who allowed it on the decision only, the result
  // without it, several steps within one second, and its own note when a helper agent finishes.
  it('joins the decision to its result, in either order, and keeps the order steps ran in', async () => {
    const bash = (command: string) => ({ tool_name: 'Bash', tool_parameters: JSON.stringify({ full_command: command }), 'session.id': 's9', 'prompt.id': 'p9' });
    const p = payload('claude-code', 'james@acme.example', [
      { ago: 60, 'event.name': 'user_prompt', 'session.id': 's9', 'prompt.id': 'p9', prompt: 'Tidy the staging tables' },
      { ago: 50, 'event.name': 'tool_decision', tool_use_id: 'z1', decision: 'accept', source: 'user_temporary', ...bash('first') },
      { ago: 50, 'event.name': 'tool_result', tool_use_id: 'z1', success: 'false', ...bash('first') },
      { ago: 50, 'event.name': 'tool_result', tool_use_id: 'a2', success: 'true', ...bash('second') },
      { ago: 50, 'event.name': 'tool_decision', tool_use_id: 'a2', decision: 'accept', source: 'config', ...bash('second') },
      { ago: 40, 'event.name': 'user_prompt', 'session.id': 's9', 'prompt.id': 'p10', prompt: '<task-notification>\n<task-id>x</task-id>' },
      { ago: 30, 'event.name': 'tool_decision', tool_use_id: 'c3', decision: 'accept', source: 'config', ...bash('third'), 'prompt.id': 'p10' },
    ]);
    const records = p.resourceLogs[0].scopeLogs[0].logRecords;
    [1, 2, 3, 4].forEach(i => { records[i].timeUnixNano = `${NOW - 50}${i}00000000`; });
    expect((await ingestCode(p)).errors).toEqual([]);
    const steps = (await search({ ...WINDOW, person: 'james' })).sessions[0].steps;
    expect(steps.map(s => [s.command, s.outcome, s.decidedBy, s.prompt])).toEqual([
      ['first', 'failed', 'user_temporary', 'Tidy the staging tables'],
      ['second', 'succeeded', 'config', 'Tidy the staging tables'],
      ['third', 'started', 'config', 'Tidy the staging tables'],
    ]);
    expect((await search({ ...WINDOW, problemsOnly: true })).sessions[0].steps.map(s => s.command)).toEqual(['first']);
  });

  it('reads a refused call as not run, whichever of its two events comes first', async () => {
    const call = (id: string) => ({ 'session.id': 's7', 'prompt.id': 'p7', tool_name: 'Bash', tool_use_id: id, tool_parameters: JSON.stringify({ full_command: 'rm -rf /srv' }) });
    const decision = (id: string, ago: number) => ({ ago, 'event.name': 'tool_decision', decision: 'reject', source: 'user_reject', ...call(id) });
    const result = (id: string, ago: number) => ({ ago, 'event.name': 'tool_result', success: 'false', ...call(id) });
    await ingestCode(payload('claude-code', 'james@acme.example', [decision('r1', 20), result('r1', 20), result('r2', 10), decision('r2', 10)]));
    expect((await search({ ...WINDOW, person: 'james' })).sessions[0].steps.map(x => x.outcome)).toEqual(['refused', 'refused']);
  });

  it('stores a call whose command holds a NUL character', async () => {
    await ingestCode(payload('claude-code', 'james@acme.example', [{ ago: 5, 'event.name': 'tool_result', 'session.id': 's6', tool_name: 'Bash', tool_use_id: 'n1', success: 'true', tool_parameters: JSON.stringify({ full_command: "printf 'a\u0000b'" }) }]));
    expect((await search({ ...WINDOW, person: 'james' })).sessions[0].steps[0].command).toBe("printf 'ab'");
  });

  it('keeps no arguments of a connector call when only the result names the connector', async () => {
    const base = { 'session.id': 's8', 'prompt.id': 'p8', tool_name: 'mcp_tool', tool_use_id: 'k1' };
    await ingestCode(payload('claude-code', 'james@acme.example', [
      { ago: 20, 'event.name': 'tool_decision', decision: 'accept', source: 'config', tool_parameters: JSON.stringify({ path: 'private-folder' }), ...base },
      { ago: 19, 'event.name': 'tool_result', success: 'true', mcp_server_scope: 'user', tool_parameters: JSON.stringify({ mcp_server_name: 'linear', mcp_tool_name: 'create_issue' }), ...base },
    ]));
    expect((await search(WINDOW)).sessions[0].steps[0]).toMatchObject({ connector: 'linear', tool: 'create_issue', command: null, outcome: 'succeeded', decidedBy: 'config' });
  });

  it('records Claude Cowork, keeping only the name of a connector call', async () => {
    await ingestCowork(payload('cowork', 'ann@acme.example', [
      { ago: 50, 'event.name': 'tool_result', 'session.id': 'c1', 'prompt.id': 'q1', tool_name: 'mcp_tool', tool_use_id: 'm1', success: 'true', mcp_server_scope: 'user',
        tool_parameters: JSON.stringify({ mcp_server_name: 'linear', mcp_tool_name: 'create_issue' }), tool_input: JSON.stringify({ body: 'Dear Ann, private' }) },
    ]));
    const { sessions } = await search({ ...WINDOW, tool: 'claude_cowork' });
    expect(sessions[0]).toMatchObject({ tool: 'Claude Cowork' });
    expect(sessions[0].steps[0]).toMatchObject({ connector: 'linear', tool: 'create_issue', command: null });
    expect(JSON.stringify(await sql.all('SELECT * FROM agent_actions'))).not.toContain('private');
  });

  it('limits a manager to their own department, before the step limit is applied', async () => {
    await ingestCode(payload('claude-code', 'james@acme.example', [drop('t3')]));
    await ingestCode(payload('claude-code', 'kate@acme.example', [drop('t4', { 'session.id': 's2' })]));
    await sql.run(`UPDATE users SET department = CASE WHEN email LIKE 'james%' THEN 'Engineering' ELSE 'Finance' END`);
    await sql.run(`UPDATE admin_users SET department = NULL`);
    expect((await search(WINDOW)).sessions).toHaveLength(2);
    const own = await search({ ...WINDOW, department: 'Finance' });
    expect(own.sessions.map(s => s.department)).toEqual(['Finance']);
  });

  it('goes when the prompts go, in both retention modes, and leaves newer actions', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    const old = NOW - 400 * 86_400;
    for (const mode of ['strip', 'purge']) {
      for (const [id, surface, at] of [['o1', 'code', old], ['o2', 'cowork', old], ['n1', 'code', NOW - 10]] as const) {
        await sql.run(`INSERT INTO agent_actions (id, user_id, surface, source, session_id, occurred_at, tool_name, outcome) VALUES (?, 'u', ?, 'otel', 's', ?, 'Bash', 'succeeded') ON CONFLICT DO NOTHING`, [id, surface, at]);
      }
      await setConfigValue('retentionMode', mode);
      await runRetentionCleanup();
      expect((await sql.all<{ id: string }>('SELECT id FROM agent_actions')).map(r => r.id), mode).toEqual(['n1']);
    }
  });
});
