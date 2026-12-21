// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Every prompt, reply and connector call is stored once, on the right prompt, for the right person,
// whichever route sees it first and in whatever order: two sessions at once, one of them on a
// machine with no telemetry; prompts seconds apart; turns that carry on after they were read;
// telemetry arriving late; merged people; records PostgreSQL cannot hold. On Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { TestSql } from './helpers/sql';
import type { ComplianceSession, ComplianceSessionMessage } from '@/lib/compliance/client';

let sql: TestSql, cleanup: () => Promise<void>, db: never;
let sync: typeof import('@/lib/compliance/session-sync');
let chat: typeof import('@/lib/compliance/chat-sync');
let link: typeof import('@/lib/otel/compliance-link');
let openai: typeof import('@/lib/openai/sync');
let setConfigValue: typeof import('@/lib/config').setConfigValue;
let code: typeof import('@/lib/otel/code-receiver').processCodeOtlpLogs;
let cowork: typeof import('@/lib/otel/cowork-receiver').processOtlpLogs;

const NOW = Math.floor(Date.now() / 1000), T0 = NOW - 7200, FLOOR = NOW - 30 * 86_400, EMAIL = 'ada@example.com';
const iso = (s: number) => new Date(s * 1000).toISOString();
let k = 0;
type Content = ComplianceSessionMessage['content'];
const text = (t: string): Content => [{ type: 'text', text: t }];
const msg = (role: string, at: number, content: Content): ComplianceSessionMessage => ({ id: `m_${++k}`, role, created_at: iso(at), model: role === 'assistant' ? 'claude-sonnet-5' : null, provenance: null, content });
const ask = (at: number, t: string) => msg('user', at, text(t));
const answer = (at: number, t: string) => msg('assistant', at, text(t));
const uses = (at: number, ...names: string[]) => msg('assistant', at, names.map(name => ({ type: 'tool_use', id: `t${++k}`, name, input: '{}' })) as Content);
const session = (id: string, surface = 'cowork_remote'): ComplianceSession => ({ id, product_surface: surface, created_at: iso(T0), updated_at: iso(T0 + 900), user: { id: 'user_ant_1', email_address: EMAIL } });
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const localCode = (n: number) => session('clls_' + Buffer.from(JSON.stringify({ s: uuid(n) })).toString('base64url'), 'claude_code');

const otel = async (sessionId: string, surface: 'cowork' | 'code', prompts: Array<[number, string]>) => {
  await sql.run(`INSERT INTO users (id, email) VALUES ('u-ada', ?) ON CONFLICT DO NOTHING`, [EMAIL]);
  for (const [at, t] of prompts) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at) VALUES (?, ?, 'u-ada', ?, ?, 'otel', ?, ?, ?)`,
      [`o${++k}`, sessionId, `${surface}_user_message`, surface, t, t, at]);
  }
};
const read = (s: ComplianceSession, messages: ComplianceSessionMessage[]) =>
  sync.syncSession(db, s.product_surface === 'cowork_remote' ? 'remote' : 'local', s, s.product_surface === 'claude_code' ? 'code' : 'cowork', messages, FLOOR);
/** Every prompt stored, oldest first: its words, session and reply. */
const prompts = async () => (await sql.all<{ content_full: string; session_id: string; reply_opening: string | null }>(
  `SELECT content_full, session_id, reply_opening FROM cowork_messages WHERE message_type LIKE '%_user_message' ORDER BY occurred_at, seq`));
const words = async () => (await prompts()).map(p => p.content_full);
const count = async (from: string) => Number((await sql.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`))!.n);
const attrs = (o: Record<string, string>) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }));
const telemetry = (service: string, records: Array<{ at: number } & Record<string, string | number>>) => ({
  resourceLogs: [{ resource: { attributes: attrs({ 'service.name': service }) }, scopeLogs: [{ logRecords: records.map(({ at, ...a }) => ({
    timeUnixNano: `${at}000000000`, attributes: attrs({ 'user.email': EMAIL, 'user.id': 'i'.repeat(64), ...Object.fromEntries(Object.entries(a).map(([key, v]) => [key, String(v)])) }),
  })) }] }],
});

beforeAll(async () => {
  const t = await (await import('./helpers/db')).createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  db = await (await import('@/lib/db/client')).getTypedClient() as never;
  sync = await import('@/lib/compliance/session-sync');
  chat = await import('@/lib/compliance/chat-sync');
  link = await import('@/lib/otel/compliance-link');
  openai = await import('@/lib/openai/sync');
  ({ setConfigValue } = await import('@/lib/config'));
  ({ processCodeOtlpLogs: code } = await import('@/lib/otel/code-receiver'));
  ({ processOtlpLogs: cowork } = await import('@/lib/otel/cowork-receiver'));
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });
beforeEach(async () => {
  await sql.exec(`DELETE FROM chat_assistant_meta; DELETE FROM openai_replies; DELETE FROM cowork_mcp_invocations; DELETE FROM cowork_messages; DELETE FROM cowork_session_stats; DELETE FROM cowork_sessions; DELETE FROM alerts; DELETE FROM otel_ingested_events; DELETE FROM compliance_sessions; DELETE FROM reply_outcome_sessions; DELETE FROM otel_identity_aliases; DELETE FROM admin_users; DELETE FROM users;`);
  await setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
  link.resetComplianceKeyCheck();
});

describe('two sessions at once, one on a machine with no telemetry', () => {
  it('Claude Code: every prompt of both is stored, each in its own session', async () => {
    await otel(uuid(1), 'code', [[T0, '<REDACTED>']]);
    await read(localCode(2), [ask(T0 + 30, 'B one'), answer(T0 + 35, 'b1'), ask(T0 + 600, 'B two'), ask(T0 + 700, 'B three')]);
    await read(localCode(1), [ask(T0 + 1, 'A one'), answer(T0 + 5, 'a1')]);
    expect((await prompts()).map(p => [p.content_full, p.session_id])).toEqual([['A one', uuid(1)], ['B one', uuid(2)], ['B two', uuid(2)], ['B three', uuid(2)]]);
  });
  it('Claude Code: "continue" typed in both is two prompts', async () => {
    await otel(uuid(1), 'code', [[T0, 'continue']]);
    await read(localCode(2), [ask(T0 + 20, 'continue'), ask(T0 + 60, 'now the tests'), ask(T0 + 90, 'ship it')]);
    expect(await words()).toEqual(['continue', 'continue', 'now the tests', 'ship it']);
  });
  it('Cowork: a single prompt nearby in another session does not lose the rest', async () => {
    await otel('otel-a', 'cowork', [[T0, '<REDACTED>']]);
    await read(session('cse_b'), [ask(T0 + 40, 'B one'), ask(T0 + 100, 'B two'), ask(T0 + 160, 'B three')]);
    expect(await count(`cowork_messages WHERE message_type = 'cowork_user_message'`)).toBe(4);
  });
  it('Cowork: picks the session whose prompts line up', async () => {
    await otel('other', 'cowork', [[T0 + 50, '<REDACTED>'], [T0 + 95, '<REDACTED>'], [T0 + 300, '<REDACTED>']]);
    await otel('own', 'cowork', [[T0 + 2, '<REDACTED>'], [T0 + 62, '<REDACTED>'], [T0 + 122, '<REDACTED>']]);
    await read(session('cse_o'), [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three')]);
    expect((await prompts()).filter(p => p.session_id === 'own').map(p => p.content_full)).toEqual(['one', 'two', 'three']);
    expect(await count('cowork_messages')).toBe(6);
  });
});

describe('two sessions with the same words, or times that nearly meet', () => {
  it('Claude Code: the same long prompt typed in both is stored for both, each with its own reply', async () => {
    await otel(uuid(1), 'code', [[T0, 'Fix the failing tests in the repo'], [T0 + 600, 'now the docs']]);
    await read(localCode(2), [ask(T0 + 30, 'Fix the failing tests in the repo'), answer(T0 + 40, 'Two done.'), ask(T0 + 300, 'B two'), ask(T0 + 400, 'B three')]);
    await read(localCode(1), [ask(T0 + 1, 'Fix the failing tests in the repo'), answer(T0 + 9, 'One done.'), ask(T0 + 601, 'now the docs')]);
    expect((await prompts()).map(p => [p.session_id === uuid(1) ? 1 : 2, p.content_full, p.reply_opening])).toEqual([
      [1, 'Fix the failing tests in the repo', 'One done.'], [2, 'Fix the failing tests in the repo', 'Two done.'], [2, 'B two', null], [2, 'B three', null], [1, 'now the docs', null]]);
  });
  it('Cowork: the same long prompt typed in both keeps every prompt', async () => {
    await otel('own-a', 'cowork', [[T0, 'Summarise the supplier contract for me'], [T0 + 510, 'shorter please']]);
    await read(session('cse_same'), [ask(T0 + 30, 'Summarise the supplier contract for me'), ask(T0 + 300, 'B two'), ask(T0 + 500, 'B three')]);
    expect(await count('cowork_messages')).toBe(5);
  });
  it('Cowork: a one-prompt session a minute from another\u2019s prompt takes nothing from it', async () => {
    await otel('own-a', 'cowork', [0, 600, 1200, 1800].map(s => [T0 + s, '<REDACTED>'] as [number, string]));
    await read(session('cse_one'), [ask(T0 + 660, 'B question'), answer(T0 + 670, 'B answer')]);
    await read(session('cse_a4'), [ask(T0 - 1, 'A0'), ask(T0 + 599, 'A1'), ask(T0 + 1199, 'A2'), ask(T0 + 1799, 'A3')]);
    expect(await words()).toEqual(['A0', 'A1', 'B question', 'A2', 'A3']);
  });
});

describe('a session that goes on', () => {
  it('under a second telemetry session with one prompt is one conversation, counted once', async () => {
    await otel('s1', 'cowork', [[T0 + 1, '<REDACTED>'], [T0 + 61, '<REDACTED>'], [T0 + 121, '<REDACTED>']]);
    await otel('s2', 'cowork', [[T0 + 3601, '<REDACTED>']]);
    await read(session('cse_r'), [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three'), ask(T0 + 3600, 'four')]);
    expect(await words()).toEqual(['one', 'two', 'three', 'four']);
  });
  it('is stored in full when telemetry\u2019s copy of a prompt is only recognised on a later read', async () => {
    const said = [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three'), uses(T0 + 121, 'mcp__slack__post')];
    await otel('s1', 'cowork', [[T0 + 130, '<REDACTED>']]); // 10 seconds out: not enough on its own
    await read(session('cse_late'), said);
    expect(await count(`cowork_messages WHERE message_type = 'cowork_user_message'`)).toBe(4);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at) VALUES ('oz', 's1', 'u-ada', 'cowork_user_message', 'cowork', 'otel', '<REDACTED>', '<REDACTED>', ?)`, [T0 + 190]);
    await read(session('cse_late'), [...said, ask(T0 + 180, 'four')]);
    expect(await words()).toEqual(['one', 'two', 'three', 'four']);
    await read(session('cse_late'), [...said, ask(T0 + 180, 'four')]);
    expect(await words()).toEqual(['one', 'two', 'three', 'four']);
  });
  it('is judged again when its words are filled in', async () => {
    await otel('s1', 'cowork', [[T0 + 1, '<REDACTED>'], [T0 + 61, '<REDACTED>']]);
    await sql.run(`INSERT INTO reply_outcome_sessions (session_id, surface, user_id, last_at, turns, judged, status, attempts, judged_at) VALUES ('s1', 'cowork', 'u-ada', ?, 2, 0, 'judged', 0, 0)`, [T0 + 61]);
    await read(session('cse_j'), [ask(T0, 'one'), ask(T0 + 60, 'two')]);
    expect(await count('reply_outcome_sessions')).toBe(0);
  });
});

it('Claude Code: a computer whose clock is five minutes out is still one copy of each prompt', async () => {
  await otel(uuid(5), 'code', [[T0 - 300, 'first'], [T0 - 200, 'second'], [T0 - 100, 'third']]);
  await read(localCode(5), [ask(T0, 'first'), ask(T0 + 100, 'second'), ask(T0 + 200, 'third'), answer(T0 + 210, 'Done.')]);
  expect((await prompts()).map(p => [p.content_full, p.reply_opening])).toEqual([['first', null], ['second', null], ['third', 'Done.']]);
});

describe('where telemetry was on for part of a session', () => {
  it('leaves out text an app added after the last prompt', async () => {
    await otel('own', 'cowork', [[T0 + 25, '<REDACTED>'], [T0 + 61, '<REDACTED>'], [T0 + 121, '<REDACTED>'], [T0 + 181, '<REDACTED>']]);
    await read(session('cse_t'), [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three'), ask(T0 + 180, 'four'), ask(T0 + 900, 'Text an app added')]);
    expect(await words()).toEqual(['one', 'two', 'three', 'four']);
  });
  it('stores what was typed before it started, in the same session, and still leaves out added text while it was on', async () => {
    await otel('own', 'cowork', [[T0 + 601, 'now draft the summary for the board'], [T0 + 661, 'shorter']]);
    await read(session('cse_p'), [ask(T0, 'early question'), ask(T0 + 600, 'now draft the summary for the board'), ask(T0 + 630, 'Text an app added'), ask(T0 + 660, 'shorter')]);
    expect((await prompts()).map(p => [p.content_full, p.session_id])).toEqual([['early question', 'own'], ['now draft the summary for the board', 'own'], ['shorter', 'own']]);
  });
});

describe('prompts close together', () => {
  it('two redacted prompts sent in one call keep their order', async () => {
    await otel('own', 'cowork', [[T0 + 1, '<REDACTED>'], [T0 + 9, '<REDACTED>']]);
    await read(session('cse_q'), [ask(T0 + 9, 'delete the logs'), ask(T0 + 9, 'no, archive them'), answer(T0 + 12, 'Archived.')]);
    expect((await prompts()).map(p => [p.content_full, p.reply_opening])).toEqual([['delete the logs', null], ['no, archive them', 'Archived.']]);
  });
  it('a steady difference between two clocks does not shift every prompt by one', async () => {
    await otel('own', 'cowork', [[T0 + 6, '<REDACTED>'], [T0 + 16, '<REDACTED>'], [T0 + 26, '<REDACTED>']]);
    await read(session('cse_c'), [ask(T0, 'one'), ask(T0 + 10, 'two'), ask(T0 + 20, 'three')]);
    expect(await words()).toEqual(['one', 'two', 'three']);
  });
  it('a prompt that begins with another is not the same prompt', async () => {
    await otel('own', 'cowork', [[T0 + 6, 'yes and restart it'], [T0 + 12, 'yes']]);
    await read(session('cse_y'), [ask(T0, 'yes and restart it'), answer(T0 + 2, 'Restarted.'), ask(T0 + 6, 'yes'), answer(T0 + 8, 'Done.')]);
    expect((await prompts()).map(p => [p.content_full, p.reply_opening])).toEqual([['yes and restart it', 'Restarted.'], ['yes', 'Done.']]);
  });
});

describe('telemetry arriving after the Compliance API', () => {
  it('takes over the prompt with its tools and session, and nothing is counted twice', async () => {
    await read(session('cse_l'), [ask(T0, 'find the contract'), uses(T0 + 3, 'mcp__drive__search'), answer(T0 + 8, 'Here it is.')]);
    await cowork(telemetry('cowork', [
      { at: T0 + 1, 'event.name': 'user_prompt', 'session.id': 'late', 'prompt.id': 'p1', prompt: 'find the contract' },
      { at: T0 + 4, 'event.name': 'tool_result', 'session.id': 'late', 'prompt.id': 'p1', tool_name: 'mcp__drive__search', tool_use_id: 'tu1', success: 'true', mcp_server_scope: 'drive', tool_parameters: JSON.stringify({ mcp_server_name: 'drive', mcp_tool_name: 'search' }) },
    ]));
    expect(await prompts()).toEqual([{ content_full: 'find the contract', session_id: 'late', reply_opening: 'Here it is.' }]);
    expect([await count(`cowork_messages WHERE message_type = 'cowork_tool_metadata'`), await count('cowork_mcp_invocations'), await count('cowork_sessions')]).toEqual([1, 1, 1]);
  });
  it('does not hand one session\u2019s prompt to another', async () => {
    await read(localCode(2), [ask(T0, 'continue'), answer(T0 + 5, 'Two.')]);
    await code(telemetry('claude-code', [{ at: T0 + 20, 'event.name': 'user_prompt', 'session.id': uuid(1), 'prompt.id': 'p9', prompt: 'continue' }]));
    expect((await prompts()).map(p => p.session_id)).toEqual([uuid(2), uuid(1)]);
  });
  it('keeps the final reply when an earlier one comes in late', async () => {
    await read(localCode(4), [ask(T0, 'why is it slow?'), answer(T0 + 30, 'Final answer.')]);
    await code(telemetry('claude-code', [
      { at: T0 + 1, 'event.name': 'user_prompt', 'session.id': uuid(4), 'prompt.id': 'p4', prompt: 'why is it slow?' },
      { at: T0 + 5, 'event.name': 'assistant_response', 'session.id': uuid(4), 'prompt.id': 'p4', response: 'Let me look.', model: 'claude-sonnet-5' },
    ]));
    expect((await prompts()).map(p => p.reply_opening)).toEqual(['Final answer.']);
  });
  it('a short prompt does not take over a longer one that starts the same', async () => {
    await read(localCode(3), [ask(T0, 'go ahead and delete it'), ask(T0 + 30, 'go')]);
    await code(telemetry('claude-code', [
      { at: T0 + 31, 'event.name': 'user_prompt', 'session.id': uuid(3), 'prompt.id': 'p2', prompt: 'go' },
      { at: T0 + 1, 'event.name': 'user_prompt', 'session.id': uuid(3), 'prompt.id': 'p1', prompt: 'go ahead and delete it' },
    ]));
    expect(await words()).toEqual(['go ahead and delete it', 'go']);
  });
});

describe('connector calls', () => {
  it('counts every call in a turn read from the Compliance API, once however often it is read', async () => {
    const m = [ask(T0, 'post the updates'), uses(T0 + 2, ...Array(5).fill('mcp__slack__post')), answer(T0 + 9, 'Posted.')];
    await read(session('cse_5'), m); await read(session('cse_5'), m);
    expect(await count('cowork_mcp_invocations')).toBe(5);
  });
  it.each([['cowork', () => cowork], ['claude-code', () => code]] as const)('counts parallel calls in %s telemetry, once however often delivered', async (service, receive) => {
    const batch = telemetry(service, [1, 2, 3].map(n => ({ at: T0, 'event.name': 'tool_result', 'session.id': 's', 'prompt.id': 'p', tool_name: 'mcp_tool', tool_use_id: `c${n}`, 'event.sequence': n, success: 'true', mcp_server_scope: 'user', tool_parameters: JSON.stringify({ mcp_server_name: 'linear', mcp_tool_name: 'create' }) })));
    await receive()(batch); await receive()(batch);
    expect(await count('cowork_mcp_invocations')).toBe(3);
  });
  it('counts every call in a Claude Chat reply, and replaces the one row an earlier version kept', async () => {
    const reply = { id: 'cm1', role: 'assistant', created_at: iso(T0), content: [1, 2, 3].map(() => ({ type: 'tool_use', name: 'search', integration_name: 'Google Drive' })) };
    const page = { chat_messages: [reply], has_more: false, last_id: null };
    const fetchWas = global.fetch;
    global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => structuredClone(page) })) as never;
    try {
      await sql.run(`INSERT INTO users (id, email) VALUES ('u-ada', ?)`, [EMAIL]);
      await sql.run(`INSERT INTO cowork_mcp_invocations (id, user_id, session_id, mcp_server, mcp_tool, occurred_at, source, surface) VALUES ('old-random-id', 'u-ada', 'chat1', 'Google Drive', 'search', ?, 'compliance', 'chat')`, [T0]);
      const c = { id: 'chat1', user: { id: 'x', email_address: EMAIL }, model: null, updated_at: iso(T0) } as never;
      await chat.syncChat(db, 'k', c, FLOOR); await chat.syncChat(db, 'k', c, FLOOR);
      expect(await count('cowork_mcp_invocations')).toBe(3);
    } finally { global.fetch = fetchWas; }
  });
});

it('a turn that carries on after it was read gains its later tools, reply and alert', async () => {
  const start = [ask(T0, 'clean up and tell the team'), uses(T0 + 2, 'Read')];
  await read(session('cse_g'), start);
  await read(session('cse_g'), [...start, uses(T0 + 900, 'Write', 'mcp__slack__post'), answer(T0 + 905, 'Sent to jane.doe@example.org')]);
  expect((await sql.all<{ t: string }>(`SELECT content_preview AS t FROM cowork_messages WHERE message_type = 'cowork_tool_metadata' ORDER BY id`)).map(r => r.t)).toEqual(['Read', 'Write', 'mcp__slack__post']);
  expect(await count('cowork_mcp_invocations')).toBe(1);
  await vi.waitFor(async () => expect(await count('alerts')).toBe(1));
});

it('a request passed word for word to a helper counts for the person each time they type it, and never for the helper', async () => {
  const same = 'review the pull request for security problems';
  await read(session('cse_h'), [
    ask(T0, same), msg('assistant', T0 + 2, [{ type: 'tool_use', id: 'ag', name: 'Agent', input: JSON.stringify({ prompt: same }) }] as Content),
    ask(T0 + 3, same), answer(T0 + 60, 'Two problems.'), ask(T0 + 1800, same), answer(T0 + 1860, 'Clean now.')]);
  expect((await prompts()).map(p => p.reply_opening)).toEqual(['Two problems.', 'Clean now.']);
});

it('a person whose two emails were merged is one person on every route', async () => {
  await sql.run(`INSERT INTO users (id, email) VALUES ('u-main', 'ada.main@example.com')`);
  await sql.run(`INSERT INTO otel_identity_aliases (email, user_id, created_at) VALUES (?, 'u-main', 0)`, [EMAIL]);
  await read(session('cse_m'), [ask(T0, 'hello there')]);
  expect(await sql.all(`SELECT DISTINCT user_id FROM cowork_messages`)).toEqual([{ user_id: 'u-main' }]);
});

it('personal data past the first 4,000 characters is still found', async () => {
  await read(session('cse_x'), [ask(T0, `${'word '.repeat(900)}card 4111 1111 1111 1111`)]);
  expect(await sql.get(`SELECT flagged, flag_reason, length(content_full) AS n FROM cowork_messages`)).toMatchObject({ flagged: 1, flag_reason: 'PII detected: credit_card', n: 4000 });
  await vi.waitFor(async () => expect(await count('alerts')).toBe(1)); // written after the sync returns
});

describe('a record PostgreSQL cannot hold', () => {
  const NUL = '\u0000';
  const pages = (sessions: Record<string, ComplianceSessionMessage[]>) => vi.fn(async (url: string) => {
    const body = url.includes('/messages') ? { data: sessions[url.split('/')[8]], next_page: null }
      : { data: url.includes('/remote?') ? Object.keys(sessions).map(id => session(id)) : [], next_page: null };
    return { ok: true, status: 200, json: async () => structuredClone(body) };
  }) as never;

  it('a NUL character in a session\u2019s prompt is removed and the sync goes on', async () => {
    const fetchWas = global.fetch;
    global.fetch = pages({ cse_bad: [ask(T0, `pasted ${NUL}binary`)], cse_good: [ask(T0 + 5, 'the next session')] });
    try {
      expect((await sync.runSessionSync()).errors).toEqual([]);
      expect(await words()).toEqual(['pasted binary', 'the next session']);
    } finally { global.fetch = fetchWas; }
  });
  it('one file record that is refused is left out, with a reason that carries no prompt text', async () => {
    const m = (id: string, role: string, content: string, at: number) => ({ type: 'CONVERSATION_MESSAGE', actor: { user_email: EMAIL }, conversation: { id: 'c1', mode: 'chat' }, message: { id, author: { type: role }, content: { type: 'text', value: content }, created_at: iso(at) }, timestamp: iso(at) });
    const interpreted = openai.interpretRecord(m('a', 'user', 'first', T0), { cowork: FLOOR, code: FLOOR });
    expect(interpreted.kind).not.toBe('skip'); // the made-up record is the shape the sync reads
    const stats = await openai.importOpenAiFiles([[m('a', 'user', 'first', T0), m('b', 'user', `private words ${NUL}`, T0 + 5), m('c', 'user', 'third', T0 + 9)]], NOW);
    expect(await words()).toEqual(['first', 'third']);
    expect(stats.errors).toHaveLength(1);
    expect(stats.errors[0]).toMatch(/^1 record could not be stored: .*\(22021\)$/);
    expect(stats.errors[0]).not.toContain('private words');
  });
});

describe('ChatGPT replies in any order', () => {
  const m = (id: string, role: string, content: string, at: number) => ({ type: 'CONVERSATION_MESSAGE', actor: { user_email: EMAIL }, conversation: { id: 'c1', mode: 'chat' }, message: { id, author: { type: role }, content: { type: 'text', value: content }, created_at: iso(at) }, timestamp: iso(at) });
  const replies = async () => (await prompts()).map(p => p.reply_opening);
  it('keeps the last reply when an earlier one is delivered again', async () => {
    await openai.importOpenAiFiles([[m('q', 'user', 'why?', T0), m('r1', 'assistant', 'Let me look.', T0 + 2), m('r2', 'assistant', 'Because of the cache.', T0 + 9)], [m('r1', 'assistant', 'Let me look.', T0 + 2)]], NOW);
    expect(await replies()).toEqual(['Because of the cache.']);
  });
  it('keeps a reply listed before its prompt', async () => {
    await openai.importOpenAiFiles([[m('r1', 'assistant', 'Because of the cache.', T0 + 9), m('q', 'user', 'why?', T0)]], NOW);
    expect(await replies()).toEqual(['Because of the cache.']);
  });
  it('gives a reply to its own prompt when that prompt comes in a later file', async () => {
    await openai.importOpenAiFiles([[m('q1', 'user', 'why?', T0), m('r2', 'assistant', 'Yes, it does.', T0 + 60)], [m('q2', 'user', 'does it matter?', T0 + 50)]], NOW);
    expect(await replies()).toEqual([null, 'Yes, it does.']);
  });
});
