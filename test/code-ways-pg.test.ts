// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Subagents and spec-driven work end to end on Postgres: Claude Code telemetry and Codex records in,
// GET /api/pulse/code/ways out, for each kind of viewer (lib/pulse/code/ways.ts).
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@/lib/audit/log', async (importActual) => ({ ...(await importActual<typeof import('@/lib/audit/log')>()), logAccess: vi.fn(async () => {}) }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const now = Math.floor(Date.now() / 1000);

beforeAll(async () => { const db = await createTestDatabase(); sql = db.sql; cleanup = db.cleanup; }, 120_000);
afterAll(async () => cleanup?.());

const attr = (key: string, value: unknown) => ({ key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: String(value) } });
let seq = 0;
async function claude(email: string, session: string, events: Array<{ name: string; at: number; attrs: Record<string, unknown> }>) {
  const { processCodeOtlpLogs } = await import('@/lib/otel/code-receiver');
  const res = await processCodeOtlpLogs({ resourceLogs: [{
    resource: { attributes: [attr('service.name', 'claude-code')] },
    scopeLogs: [{ logRecords: events.map(e => ({
      timeUnixNano: `${e.at}000000000`, body: { stringValue: `claude_code.${e.name}` },
      attributes: [attr('event.name', e.name), attr('user.email', email), attr('user.id', `inst-${email}`), attr('session.id', session), attr('event.sequence', ++seq), ...Object.entries(e.attrs).map(([k, v]) => attr(k, v))],
    })) }],
  }] });
  expect(res.errors).toEqual([]);
}
const call = (at: number, agent: string | null, tokens: number) => ({ name: 'api_request', at, attrs: { model: 'claude-sonnet-5', input_tokens: tokens, output_tokens: 0, request_id: `r${++seq}`, ...(agent ? { 'agent.name': agent, query_source: `agent:custom:${agent}` } : {}) } });

async function signIn(email: string, role: string, department: string | null, linked: string | null) {
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const existing = await sql.get<{ id: string }>('SELECT id FROM admin_users WHERE email = ?', [email]);
  const id = existing?.id ?? (await createAdminUser({ email, passwordHash: 'x', role: role as never, department })).id;
  await sql.run('UPDATE admin_users SET role = ?, department = ?, role_from_department = 0, linked_cowork_user_id = ? WHERE id = ?', [role, department, linked, id]);
  return (await createSession({ userId: id, expiresAt: now + 3600 })).token;
}
const ways = async (token: string, query: string) => {
  const { GET } = await import('@/app/api/pulse/code/ways/route');
  const res = await GET(new NextRequest(`http://localhost/api/pulse/code/ways?${query}`, { headers: { cookie: `ccc_session=${token}`, host: 'localhost' } }));
  return { status: res.status, body: await res.json() };
};
const idOf = async (email: string) => (await sql.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email]))!.id;

describe('subagents and spec-driven work', () => {
  let ada: string, ben: string, zoe: string;

  beforeAll(async () => {
    await claude('ada@test.local', 'cc-1', [
      { name: 'user_prompt', at: now - 5000, attrs: { prompt: '/speckit-specify Build a photo organiser', prompt_length: 40 } },
      call(now - 4990, null, 1_000_000), call(now - 4980, 'code-reviewer', 1_000_000),
      { name: 'tool_result', at: now - 4900, attrs: { tool_name: 'Write', success: 'true', tool_input: JSON.stringify({ file_path: '/w/app/specs/001-photo-organiser/spec.md', content: 'the secret plan' }) } },
      { name: 'tool_result', at: now - 4800, attrs: { tool_name: 'Edit', success: 'true', tool_parameters: JSON.stringify({ file_path: '/w/app/specs/001-photo-organiser/tasks.md' }) } },
      { name: 'tool_result', at: now - 4700, attrs: { tool_name: 'Write', success: 'false', tool_input: JSON.stringify({ file_path: '/w/app/specs/002-never/spec.md' }) } },
      { name: 'skill_activated', at: now - 4600, attrs: { 'skill.name': 'speckit-implement' } },
    ]);
    await claude('ben@test.local', 'cc-2', [{ name: 'user_prompt', at: now - 4000, attrs: { prompt: 'fix the login page', prompt_length: 18 } }, call(now - 3990, null, 1_000_000)]);
    await claude('zoe@test.local', 'cc-3', [{ name: 'user_prompt', at: now - 3000, attrs: { prompt: '<REDACTED>', prompt_length: 9, command_name: 'opsx:propose' } }, call(now - 2990, 'Explore', 500_000)]);
    [ada, ben, zoe] = [await idOf('ada@test.local'), await idOf('ben@test.local'), await idOf('zoe@test.local')];
    for (const [id, d] of [[ada, 'Engineering'], [ben, 'Engineering'], [zoe, 'Sales']]) {
      await sql.run('UPDATE users SET department = ? WHERE id = ?', [d, id]);
      await sql.run('UPDATE admin_users SET department = ? WHERE linked_cowork_user_id = ?', [d, id]);
    }
  });

  it('keeps the approach, step and folder name, and nothing from the file', async () => {
    const rows = await sql.all<{ step: string; feature: string; product: string }>('SELECT step, feature, product FROM code_spec_steps WHERE user_id = ? ORDER BY first_at', [ada]);
    expect(rows).toEqual([
      { step: 'spec', feature: '', product: 'claude' }, { step: 'spec', feature: '001-photo-organiser', product: 'claude' },
      { step: 'tasks', feature: '001-photo-organiser', product: 'claude' }, { step: 'build', feature: '', product: 'claude' },
    ]);
    expect(JSON.stringify(await sql.all('SELECT * FROM code_spec_steps'))).not.toContain('secret');
  });

  it('shows the organisation who uses subagents and who starts with a spec, with no names', async () => {
    const admin = await signIn('boss@test.local', 'admin', null, null);
    const { body } = await ways(admin, 'scope=org');
    expect(body.subagents).toMatchObject({ people: 3, peopleUsing: 2, total: 2 });
    expect(body.subagents.rows.map((r: { name: string; people: number }) => [r.name, r.people])).toEqual([['code-reviewer', 1], ['Explore', 1]]);
    expect(body.subagents.shareOfSpend).toBeCloseTo(1.5 / 3.5, 5);
    expect(body.specs).toMatchObject({ people: 3, peopleUsing: 2, features: 2, list: [] });
    expect(body.specs.steps).toEqual([{ step: 'spec', features: 2 }, { step: 'plan', features: 2 }, { step: 'tasks', features: 2 }, { step: 'build', features: 1 }]);
    expect(body.specs.approaches.map((a: { label: string }) => a.label)).toEqual(['GitHub Spec Kit', 'OpenSpec']);
    expect(body.specs.departments).toEqual([{ department: 'Sales', people: 1, peopleUsing: 1 }, { department: 'Engineering', people: 2, peopleUsing: 1 }]);
    expect((await ways(admin, 'scope=org&vendor=openai')).body.subagents).toBeNull();
  });

  it('shows a person their own features and cost, and a colleague neither the names nor the cost', async () => {
    const mine = (await ways(await signIn('ada@test.local', 'pulse', 'Engineering', ada), '')).body;
    expect(mine.specs.list).toEqual([expect.objectContaining({ feature: '001-photo-organiser', reached: 'build' })]);
    expect(mine.subagents.spendUsd).toBeGreaterThan(0);
    const colleague = await signIn('ben@test.local', 'pulse', 'Engineering', ben);
    const seen = (await ways(colleague, `userId=${ada}`)).body;
    expect(seen.specs).toMatchObject({ features: 1, list: [], namesHidden: true });
    expect(seen.subagents).toMatchObject({ total: 1, spendUsd: null, shareOfSpend: null });
    expect(JSON.stringify(seen)).not.toContain('photo-organiser');
    expect((await ways(colleague, `userId=${zoe}`)).status).toBe(403);
    expect((await ways(colleague, 'scope=org')).status).toBe(403);
    expect((await ways(colleague, 'dept=Sales')).status).toBe(403);
    expect((await ways(colleague, 'dept=Engineering')).body.specs).toMatchObject({ features: 1, list: [], namesHidden: true });
  });

  it('shows a manager a department by name, and a viewer without them', async () => {
    const manager = await signIn('manager@test.local', 'manager', 'Engineering', null);
    expect((await ways(manager, 'dept=Engineering')).body.specs.list[0].feature).toBe('001-photo-organiser');
    const viewer = await signIn('viewer@test.local', 'viewer', null, null);
    expect((await ways(viewer, 'dept=Engineering')).body.specs).toMatchObject({ features: 1, list: [], namesHidden: true });
    expect((await ways(viewer, `userId=${ada}`)).status).toBe(403);
  });

  it('reads Codex work the same way, from its commands and patches', async () => {
    const { importOpenAiFiles } = await import('@/lib/openai/sync');
    const record = (type: string, at: number, details: Record<string, unknown>) => ({
      type: 'CODEX_LOG', event_id: `cx-${++seq}`, event_type: type, client_id: 'CODEX_CLI', timestamp: new Date(at * 1000).toISOString(),
      actor: { type: 'ACCOUNT_USER', user_id: 'user-Codex1', user_email: 'ben@test.local' }, event_details: { session_id: 'cx-s1', ...details },
    });
    const patch = '*** Begin Patch\n*** Add File: openspec/changes/add-dark-mode/proposal.md\n+the secret plan\n*** End Patch';
    const stats = await importOpenAiFiles([[
      record('PROMPT_SENT', now - 2000, { prompt_text: '$openspec-propose add dark mode' }),
      record('TOOL_CALL_COMPLETED', now - 1990, { tool_name: 'apply_patch', tool_input: patch }),
      record('TOOL_CALL_FAILED', now - 1980, { tool_name: 'apply_patch', tool_input: patch.replace('add-dark-mode', 'never') }),
    ]]);
    expect(stats.errors).toEqual([]);
    const { buildWays } = await import('@/lib/pulse/code/ways');
    const codex = await buildWays({ vendor: 'openai', userIds: [ben] });
    expect(codex.subagents).toBeNull();
    expect(codex.specs.list).toEqual([expect.objectContaining({ feature: 'add-dark-mode', label: 'OpenSpec' })]);
    expect((await buildWays({ vendor: 'claude', userIds: [ben] })).specs.features).toBe(0);
    expect(JSON.stringify(await sql.all('SELECT * FROM code_spec_steps'))).not.toContain('secret');
  });

  it('moves the steps with a session another one takes over, keeping what it already has', async () => {
    const { dropEmptySession } = await import('@/lib/otel/compliance-link');
    const { storeSpecSigns } = await import('@/lib/pulse/code/spec-store');
    const { getTypedClient } = await import('@/lib/db/client');
    const db = await getTypedClient();
    await sql.run("INSERT INTO cowork_sessions (id, conversation_id, user_id, started_at, source) VALUES ('old-s', 'old-s', ?, ?, 'compliance')", [ada, now]);
    const at = (sessionId: string) => ({ userId: ada, sessionId, product: 'claude' as const, occurredAt: now });
    const sign = (s: 'spec' | 'plan') => ({ approach: 'kiro' as const, step: s, feature: 'moved' });
    await storeSpecSigns(db, at('old-s'), [sign('spec'), sign('plan')]);
    await storeSpecSigns(db, at('new-s'), [sign('spec')]);
    await db.transaction(async tx => { await dropEmptySession(tx, 'old-s', 'new-s'); });
    expect(await sql.all("SELECT session_id, step FROM code_spec_steps WHERE feature = 'moved' ORDER BY step")).toEqual([{ session_id: 'new-s', step: 'plan' }, { session_id: 'new-s', step: 'spec' }]);
  });

  it('reads the steps of what was stored before, once', async () => {
    await sql.run('DELETE FROM code_spec_steps');
    const { backfillSpecSteps } = await import('@/lib/pulse/code/spec-store');
    expect(await backfillSpecSteps()).toBe(3);
    expect(await sql.all('SELECT step FROM code_spec_steps ORDER BY first_at')).toEqual([{ step: 'spec' }, { step: 'build' }, { step: 'tasks' }]);
    expect(await backfillSpecSteps()).toBe(0);
  });
});
