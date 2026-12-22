// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A prompt that both telemetry and the Compliance API saw is counted once, however late or far out
// one of them is, and pairing the wrong two sessions never loses a prompt. On Postgres.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { TestSql } from './helpers/sql';
import type { ComplianceSession, ComplianceSessionMessage } from '@/lib/compliance/client';

let sql: TestSql, cleanup: () => Promise<void>, db: never;
let sync: typeof import('@/lib/compliance/session-sync');
let link: typeof import('@/lib/otel/compliance-link');
let code: typeof import('@/lib/otel/code-receiver').processCodeOtlpLogs;

const NOW = Math.floor(Date.now() / 1000), T0 = NOW - 7200, FLOOR = NOW - 30 * 86_400, EMAIL = 'ada@example.com', R = '<REDACTED>';
const iso = (s: number) => new Date(s * 1000).toISOString();
let k = 0;
type Content = ComplianceSessionMessage['content'];
const msg = (role: string, at: number, content: Content): ComplianceSessionMessage => ({ id: `m_${++k}`, role, created_at: iso(at), model: role === 'assistant' ? 'claude-sonnet-5' : null, provenance: null, content });
const ask = (at: number, text: string) => msg('user', at, [{ type: 'text', text }]);
const answer = (at: number, text: string) => msg('assistant', at, [{ type: 'text', text }]);
const uses = (at: number, ...names: string[]) => msg('assistant', at, names.map(name => ({ type: 'tool_use', id: `t${++k}`, name, input: '{}' })) as Content);
const cloud = (id: string): ComplianceSession => ({ id, product_surface: 'cowork_remote', created_at: iso(T0), updated_at: iso(T0 + 900), user: { id: 'user_ant_1', email_address: EMAIL } });
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const localCode = (n: number): ComplianceSession => ({ ...cloud('clls_' + Buffer.from(JSON.stringify({ s: uuid(n) })).toString('base64url')), product_surface: 'claude_code' });
const read = (s: ComplianceSession, m: ComplianceSessionMessage[]) =>
  sync.syncSession(db, s.product_surface === 'cowork_remote' ? 'remote' : 'local', s, s.product_surface === 'claude_code' ? 'code' : 'cowork', m, FLOOR);
/** Telemetry's prompts in one session, `at` seconds after T0 by a clock that is `clockOut` seconds out, received three seconds later. */
const otel = async (session: string, surface: 'cowork' | 'code', prompts: Array<[at: number, words: string]>, clockOut = 0) => {
  await sql.run(`INSERT INTO users (id, email) VALUES ('u-ada', ?) ON CONFLICT DO NOTHING`, [EMAIL]);
  await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at, created_at) VALUES (?, ?, (SELECT id FROM users WHERE email = ?), 'otel', ?, ?) ON CONFLICT DO NOTHING`, [session, session, EMAIL, T0, T0]);
  for (const [at, t] of prompts) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at, ingested_at) VALUES (?, ?, (SELECT id FROM users WHERE email = ?), ?, ?, 'otel', ?, ?, ?, ?)`,
      [`o${++k}`, session, EMAIL, `${surface}_user_message`, surface, t, t, T0 + at + clockOut, T0 + at + 3]);
  }
};
const tools = async (session: string, ...names: string[]) => { for (const n of names) await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, tool_success, occurred_at) VALUES (?, ?, 'u-ada', 'cowork_tool_metadata', 'cowork', 'otel', ?, 1, ?)`, [`o${++k}`, session, n, T0 + 5]); };
const words = async () => (await sql.all<{ t: string }>(`SELECT content_full AS t FROM cowork_messages WHERE message_type LIKE '%_user_message' ORDER BY occurred_at, seq`)).map(r => r.t);
const sessions = async () => (await sql.all<{ id: string }>('SELECT id FROM cowork_sessions ORDER BY id')).map(r => r.id);

beforeAll(async () => {
  const t = await (await import('./helpers/db')).createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  db = await (await import('@/lib/db/client')).getTypedClient() as never;
  sync = await import('@/lib/compliance/session-sync');
  link = await import('@/lib/otel/compliance-link');
  ({ processCodeOtlpLogs: code } = await import('@/lib/otel/code-receiver'));
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });
beforeEach(async () => {
  await sql.exec('DELETE FROM cowork_mcp_invocations; DELETE FROM cowork_messages; DELETE FROM cowork_session_stats; DELETE FROM cowork_sessions; DELETE FROM alerts; DELETE FROM otel_ingested_events; DELETE FROM compliance_sessions; DELETE FROM reply_outcome_sessions; DELETE FROM admin_users; DELETE FROM users;');
  await (await import('@/lib/config')).setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
  link.resetComplianceKeyCheck();
});

describe('Cowork: one copy of each prompt when telemetry starts late', () => {
  it.each([8, 45, 100])('one redacted prompt, telemetry %i seconds behind', async late => {
    await otel('own', 'cowork', [[late, R]]);
    await read(cloud('cse_1'), [ask(T0, 'find the contract'), answer(T0 + 200, 'Here.')]);
    expect(await words()).toEqual(['find the contract']);
  });
  it('two redacted prompts, only the first behind', async () => {
    await otel('own', 'cowork', [[20, R], [302, R]]);
    await read(cloud('cse_2'), [ask(T0, 'one'), ask(T0 + 300, 'two')]);
    expect(await words()).toEqual(['one', 'two']);
  });
  it('telemetry also has two redacted notes Claude wrote to itself', async () => {
    await otel('own', 'cowork', [[1, R], [61, R], [80, R], [301, R], [330, R], [601, R]]);
    await read(cloud('cse_3'), [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 300, 'three'), ask(T0 + 600, 'four')]);
    const all = await words();
    expect(all).toHaveLength(6);
    expect(all.filter(w => w !== R)).toEqual(['one', 'two', 'three', 'four']);
  });
  it('a slash command, then one prompt with the same words a second apart', async () => {
    await otel('own', 'cowork', [[0, '/compact'], [31, 'now write the summary']]);
    await read(cloud('cse_4'), [ask(T0 + 30, 'now write the summary')]);
    expect(await words()).toEqual(['/compact', 'now write the summary']);
  });
  it('two one-prompt sessions started a minute apart each get their own words', async () => {
    await otel('a', 'cowork', [[40, R]]); await otel('b', 'cowork', [[100, R]]);
    await read(cloud('cse_b'), [ask(T0 + 60, 'B')]); await read(cloud('cse_a'), [ask(T0, 'A')]);
    expect(await sql.all(`SELECT session_id, content_full FROM cowork_messages ORDER BY session_id`)).toEqual([{ session_id: 'a', content_full: 'A' }, { session_id: 'b', content_full: 'B' }]);
  });
});

describe('Cowork: a session paired with the wrong one loses nothing', () => {
  it('a one-prompt session with no telemetry, beside a one-prompt session with it', async () => {
    await otel('a', 'cowork', [[2, R]]);
    await read(cloud('cse_b'), [ask(T0 - 10, 'B')]); await read(cloud('cse_a'), [ask(T0, 'A')]);
    expect((await words()).sort()).toEqual(['A', 'B']);
  });
  it('the session without telemetry goes on afterwards', async () => {
    await otel('a', 'cowork', [[30, R]]);
    const b = [ask(T0, 'B one')];
    await read(cloud('cse_b'), b);
    await read(cloud('cse_b'), [...b, ask(T0 + 400, 'B two'), ask(T0 + 800, 'B three')]);
    await read(cloud('cse_a'), [ask(T0 + 29, 'A')]);
    expect((await words()).sort()).toEqual(['A', 'B one', 'B three', 'B two']);
  });
  it('the session with telemetry has many prompts and one was given to the other', async () => {
    await otel('a', 'cowork', [[0, 'start'], [300, 'continue'], [600, 'finish it off please']]);
    await read(cloud('cse_b'), [ask(T0 + 310, 'continue')]);
    await read(cloud('cse_a'), [ask(T0, 'start'), ask(T0 + 300, 'continue'), ask(T0 + 600, 'finish it off please')]);
    expect(await words()).toEqual(['start', 'continue', 'continue', 'finish it off please']);
  });
  it('is not paired at all when the two used different tools', async () => {
    await otel('a', 'cowork', [[3, R], [63, R]]); await tools('a', 'Read', 'Bash', 'Write');
    await read(cloud('cse_b'), [ask(T0, 'B one'), uses(T0 + 4, 'WebSearch', 'WebFetch', 'mcp__slack__post'), ask(T0 + 60, 'B two')]);
    await read(cloud('cse_a'), [ask(T0 + 2, 'A one'), uses(T0 + 5, 'Read', 'Bash', 'Write'), ask(T0 + 62, 'A two')]);
    expect(await sql.all(`SELECT session_id, content_full FROM cowork_messages WHERE message_type = 'cowork_user_message' ORDER BY session_id, occurred_at`)).toEqual([
      { session_id: 'a', content_full: 'A one' }, { session_id: 'a', content_full: 'A two' }, { session_id: 'cse_b', content_full: 'B one' }, { session_id: 'cse_b', content_full: 'B two' }]);
  });
});

describe('Claude Code on a computer whose clock is far out', () => {
  it.each([-300, 300, 7000])('one redacted prompt, %i seconds out', async out => {
    await otel(uuid(1), 'code', [[0, R]], out);
    await read(localCode(1), [ask(T0, 'fix the test'), answer(T0 + 9, 'Fixed.')]);
    expect(await words()).toEqual(['fix the test']);
  });
  it.each([-300, 300])('three redacted prompts, %i seconds out', async out => {
    await otel(uuid(1), 'code', [[0, R], [100, R], [200, R]], out);
    await read(localCode(1), [ask(T0, 'one'), ask(T0 + 100, 'two'), ask(T0 + 200, 'three')]);
    expect(await words()).toEqual(['one', 'two', 'three']);
  });
  it('with words, and no record of when they were received', async () => {
    await otel(uuid(1), 'code', [[0, 'one'], [100, 'two']], 5000);
    await sql.run('UPDATE cowork_messages SET ingested_at = NULL');
    await read(localCode(1), [ask(T0, 'one'), ask(T0 + 100, 'two'), answer(T0 + 110, 'Done.')]);
    expect(await words()).toEqual(['one', 'two']);
  });
});

describe('Claude Code when telemetry starts, or comes back, part-way through', () => {
  const event = async (at: number, prompt: string, id: string) => {
    const attrs = (o: Record<string, string>) => Object.entries(o).map(([key, stringValue]) => ({ key, value: { stringValue } }));
    await code({ resourceLogs: [{ resource: { attributes: attrs({ 'service.name': 'claude-code' }) }, scopeLogs: [{ logRecords: [{
      timeUnixNano: `${T0 + at}000000000`, attributes: attrs({ 'user.email': EMAIL, 'user.id': 'i'.repeat(64), 'event.name': 'user_prompt', 'session.id': uuid(1), 'prompt.id': id, prompt }) }] }] }] } as never);
  };
  const early = () => [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three')];
  it('redacted prompts typed an hour after the session was stored are new prompts', async () => {
    const m = early();
    await read(localCode(1), m);
    await event(4000, R, 'p4'); await event(4300, R, 'p5');
    await read(localCode(1), [...m, ask(T0 + 4000, 'four'), ask(T0 + 4300, 'five')]);
    expect(await words()).toEqual(['one', 'two', 'three', 'four', 'five']);
  });
  it('"continue" typed again an hour later is a new prompt', async () => {
    const m = [ask(T0, 'continue')];
    await read(localCode(1), m);
    await event(4000, 'continue', 'p2');
    await read(localCode(1), [...m, ask(T0 + 4000, 'continue')]);
    expect(await words()).toEqual(['continue', 'continue']);
  });
  it('prompts from before are not lined up with what telemetry sent later', async () => {
    await otel(uuid(1), 'code', [[3600, R], [3700, R], [3760, R]]);
    await read(localCode(1), [...early(), ask(T0 + 3700, 'four')]);
    expect(await words()).toEqual(['one', 'two', 'three', R, 'four', R]);
  });
  it('a prompt typed a minute before telemetry started', async () => {
    await otel(uuid(1), 'code', [[74, R]]);
    await read(localCode(1), [ask(T0, 'one'), ask(T0 + 72, 'two')]);
    expect(await words()).toEqual(['one', 'two']);
  });
  it('one prompt before, then only a slash command', async () => {
    await otel(uuid(1), 'code', [[3600, R]]);
    await read(localCode(1), [ask(T0, 'one')]);
    expect(await words()).toEqual(['one', R]);
  });
  it('telemetry from weeks ago does not hide what is typed now without it', async () => {
    await otel(uuid(1), 'code', [[-20 * 86_400, R], [-20 * 86_400 + 60, R]]);
    await read(localCode(1), [ask(T0, 'today')]);
    expect(await words()).toEqual([R, R, 'today']);
  });
});

describe('Cowork: redacted notes Claude wrote to itself', () => {
  it('a session that goes on after it was read, with notes before its next prompt', async () => {
    const m = [ask(T0, 'one'), ask(T0 + 60, 'two'), ask(T0 + 120, 'three')];
    await otel('own', 'cowork', [[1, R], [61, R], [121, R]]);
    await read(cloud('cse_g'), m);
    await otel('own', 'cowork', [[700, R], [760, R], [820, R], [1001, R]]);
    await read(cloud('cse_g'), [...m, ask(T0 + 1000, 'four')]);
    const all = await words();
    expect([all.length, all.filter(w => w !== R)]).toEqual([7, ['one', 'two', 'three', 'four']]);
  });
  it('as many notes as prompts', async () => {
    await otel('own', 'cowork', [[1, R], [30, R], [301, R], [340, R]]);
    await read(cloud('cse_n'), [ask(T0, 'one'), ask(T0 + 300, 'two')]);
    const all = await words();
    expect([all.length, all.filter(w => w !== R)]).toEqual([4, ['one', 'two']]);
  });
});

it('no empty session is left when a stored prompt is later found in telemetry', async () => {
  const first = [ask(T0, 'one'), uses(T0 + 2, 'Read')];
  await read(cloud('cse_e'), first);
  expect(await sessions()).toEqual(['cse_e']);
  await otel('own', 'cowork', [[1, R], [61, R]]);
  await read(cloud('cse_e'), [...first, ask(T0 + 60, 'two')]);
  expect(await words()).toEqual(['one', 'two']);
  expect(await sessions()).toEqual(['own']);
});
