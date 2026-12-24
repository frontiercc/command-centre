// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// lib/compliance/session-sync.ts and lib/otel/compliance-link.ts on real Postgres.
//
//  - A session OTel never saw: its typed prompts are inserted as Compliance API
//    rows with the reply's opening and the tool names; personal data is flagged.
//  - A Cowork session OTel saw with <REDACTED> prompts: the words are filled into
//    OTel's rows (and flagged); a Compliance API prompt with no OTel twin is dropped.
//  - A Claude Code session OTel saw with words: nothing but the reply and the link is
//    written; the session id hint picks the right row.
//  - Reading a session again writes nothing twice.
//  - runSessionSync: a session still active is left for later; a session already
//    read at its updated_at is not fetched again; the cursor moves after a full walk;
//    other products are skipped; the remote list is ordered by updated_at.
//  - OTel arriving after the sync took the prompt over instead of writing a second row;
//    Claude Code's assistant_response stores the reply, a helper agent's is skipped.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { ComplianceSession, ComplianceSessionMessage } from '@/lib/compliance/client';

type Rows = Array<Record<string, unknown>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
let cleanup: () => Promise<void>;
let sqlTag: typeof import('drizzle-orm').sql;
let sync: typeof import('@/lib/compliance/session-sync');
let code: typeof import('@/lib/otel/code-receiver');
let cowork: typeof import('@/lib/otel/cowork-receiver');
let link: typeof import('@/lib/otel/compliance-link');
let config: typeof import('@/lib/config');

const NOW = Math.floor(Date.now() / 1000);
const T0 = NOW - 3600; // an hour ago: settled
const iso = (s: number) => new Date(s * 1000).toISOString();
const EMAIL = 'sessions@example.com';
const FLOOR = NOW - 30 * 86400;

async function q(text: string, ...params: unknown[]): Promise<Rows> {
  const parts = text.split(/\$\d+/);
  let stmt = sqlTag.raw(parts[0]);
  for (let i = 1; i < parts.length; i++) stmt = sqlTag`${stmt}${params[i - 1]}${sqlTag.raw(parts[i])}`;
  const r = await db.execute(stmt);
  return (r.rows ?? r) as Rows;
}

const session = (id: string, surface: string, updated = T0 + 100): ComplianceSession =>
  ({ id, product_surface: surface, created_at: iso(T0), updated_at: iso(updated), user: { id: 'user_ant_1', email_address: EMAIL } });
let k = 0;
const msg = (role: string, at: number, content: ComplianceSessionMessage['content'], model: string | null = null): ComplianceSessionMessage =>
  ({ id: `clsm_${++k}`, role, created_at: iso(at), model, provenance: null, content });
const text = (t: string) => [{ type: 'text', text: t }];

async function otelPrompt(id: string, surface: 'cowork' | 'code', at: number, content: string, sessionId = 'otel-sess', userId = 'u-sess') {
  await q(`INSERT INTO users (id, email, first_seen_at, last_seen_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, userId, EMAIL, NOW, NOW);
  await q(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, occurred_at, prompt_id)
           VALUES ($1, $2, $3, $4, $5, 'otel', $6, $7, $8, $9)`,
    id, sessionId, userId, surface === 'code' ? 'code_user_message' : 'cowork_user_message', surface, content, content, at, `p-${id}`);
}

describe('Compliance API session sync (postgres)', () => {
  beforeAll(async () => {
    const { createTestDbClient } = await import('./helpers/db');
    const c = await createTestDbClient('postgres');
    db = c.client; cleanup = c.cleanup;
    sqlTag = (await import('drizzle-orm')).sql;
    sync = await import('@/lib/compliance/session-sync');
    code = await import('@/lib/otel/code-receiver');
    cowork = await import('@/lib/otel/cowork-receiver');
    link = await import('@/lib/otel/compliance-link');
    config = await import('@/lib/config');
  }, 180_000);
  afterAll(async () => { if (cleanup) await cleanup(); });

  beforeEach(async () => {
    for (const tbl of ['pulse_classifications', 'pulse_events', 'pulse_skill_runs', 'cowork_messages', 'cowork_mcp_invocations',
      'cowork_skill_invocations', 'code_assistant_meta', 'cowork_sessions', 'alerts', 'otel_ingested_events', 'compliance_sessions', 'skill_library_entries']) {
      await q(`DELETE FROM ${tbl}`);
    }
    await q(`DELETE FROM admin_users WHERE email LIKE '%@example.com'`);
    await q(`DELETE FROM users WHERE email LIKE '%@example.com'`);
    await q(`DELETE FROM config WHERE key LIKE 'compliance_%'`);
    link.resetComplianceKeyCheck();
  });

  it('a session OTel never saw: prompts inserted with replies, tools and flags', async () => {
    const msgs = [
      msg('user', T0, text('<system-reminder>tz</system-reminder>Draft the Q3 board summary')),
      msg('assistant', T0 + 5, [{ type: 'tool_use', id: 't1', name: 'mcp__gdrive__search', input: '{}' }], 'claude-sonnet-5'),
      msg('user', T0 + 6, [{ type: 'tool_result', tool_use_id: 't1', name: 'mcp__gdrive__search', is_error: false }]),
      msg('assistant', T0 + 9, text('Here is the summary of the quarter.'), 'claude-sonnet-5'),
      msg('user', T0 + 60, text('send it to jane.doe@example.org')),
      msg('assistant', T0 + 65, text('Sent.'), 'claude-sonnet-5'),
    ];
    const r = await sync.syncSession(db, 'remote', session('cse_1', 'cowork_remote'), 'cowork', msgs, FLOOR);
    expect(r).toMatchObject({ prompts: 2, filled: 0, otelSeen: false });

    const rows = await q(`SELECT * FROM cowork_messages WHERE message_type = 'cowork_user_message' ORDER BY occurred_at`);
    expect(rows.map(x => x.content_full)).toEqual(['Draft the Q3 board summary', 'send it to jane.doe@example.org']);
    expect(rows.every(x => x.source === 'compliance' && x.session_id === 'cse_1' && x.session_location === 'remote')).toBe(true);
    expect(rows[0].reply_opening).toBe('Here is the summary of the quarter.');
    expect(Number(rows[0].reply_words)).toBe(7);
    expect(rows[0].reply_model).toBe('claude-sonnet-5');
    expect(Number(rows[1].flagged)).toBe(1);
    expect(String(rows[1].flag_reason)).toContain('PII detected: email');

    const tools = await q(`SELECT content_preview, tool_success FROM cowork_messages WHERE message_type = 'cowork_tool_metadata'`);
    expect(tools).toEqual([{ content_preview: 'mcp__gdrive__search', tool_success: 1 }]);
    const mcp = await q(`SELECT mcp_server, mcp_tool, source, surface FROM cowork_mcp_invocations`);
    expect(mcp).toEqual([{ mcp_server: 'gdrive', mcp_tool: 'search', source: 'compliance', surface: 'cowork' }]);
    await vi.waitFor(async () => expect((await q(`SELECT 1 FROM alerts`)).length).toBeGreaterThan(0));

    // Read again: nothing doubles, no second alert.
    const alertsBefore = (await q(`SELECT 1 FROM alerts`)).length;
    const again = await sync.syncSession(db, 'remote', session('cse_1', 'cowork_remote'), 'cowork', msgs, FLOOR);
    expect(again.prompts).toBe(0);
    expect((await q(`SELECT 1 FROM cowork_messages WHERE message_type = 'cowork_user_message'`)).length).toBe(2);
    expect((await q(`SELECT 1 FROM cowork_messages WHERE message_type = 'cowork_tool_metadata'`)).length).toBe(1);
    await new Promise(res => setTimeout(res, 200));
    expect((await q(`SELECT 1 FROM alerts`)).length).toBe(alertsBefore);
  });

  it('the same words typed twice: two rows from the Compliance API alone, and two OTel rows each filled with their own', async () => {
    const talk = () => [
      msg('user', T0, text('Clear out the old logs')),
      msg('assistant', T0 + 5, text('Shall I delete them?'), 'claude-sonnet-5'),
      msg('user', T0 + 20, text('yes')),
      msg('assistant', T0 + 25, text('Deleted. Restart the server too?'), 'claude-sonnet-5'),
      msg('user', T0 + 40, text('yes')),
      msg('assistant', T0 + 45, text('Restarted.'), 'claude-sonnet-5'),
    ];
    const replies = async () => (await q(`SELECT content_full, reply_opening FROM cowork_messages WHERE message_type = 'cowork_user_message' ORDER BY occurred_at`)).map(r => [r.content_full, r.reply_opening]);
    const want = [['Clear out the old logs', 'Shall I delete them?'], ['yes', 'Deleted. Restart the server too?'], ['yes', 'Restarted.']];

    // OTel never saw it.
    expect(await sync.syncSession(db, 'remote', session('cse_yes', 'cowork_remote'), 'cowork', talk(), FLOOR)).toMatchObject({ prompts: 3, otelSeen: false });
    expect(await replies()).toEqual(want);

    // OTel saw it, with the words, with none, and with a mix: never a fourth row.
    const userId = String((await q(`SELECT id FROM users WHERE email = $1`, EMAIL))[0].id);
    for (const words of [['Clear out the old logs', 'yes', 'yes'], ['<REDACTED>', '<REDACTED>', '<REDACTED>'], ['Clear out the old logs', '<REDACTED>', 'yes']]) {
      await q(`DELETE FROM cowork_messages`);
      for (const [i, w] of words.entries()) await otelPrompt(`y${i}`, 'cowork', T0 + 1 + i * 20, w, 'otel-sess', userId);
      const r = await sync.syncSession(db, 'remote', session('cse_yes', 'cowork_remote'), 'cowork', talk(), FLOOR);
      expect(r, words.join()).toMatchObject({ prompts: 0, filled: words.filter(w => w === '<REDACTED>').length, otelSeen: true });
      expect(await replies(), words.join()).toEqual(want);
    }
  });

  it('the same words typed twice, stored from the Compliance API first: OTel takes over both rows, one each', async () => {
    await config.setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
    link.resetComplianceKeyCheck();
    const msgs = [
      msg('user', T0, text('go on')), msg('assistant', T0 + 5, text('First.'), 'claude-sonnet-5'),
      msg('user', T0 + 40, text('go on')), msg('assistant', T0 + 45, text('Second.'), 'claude-sonnet-5'),
    ];
    await sync.syncSession(db, 'remote', session('cse_go', 'cowork_remote'), 'cowork', msgs, FLOOR);
    const attr = (key: string, stringValue: string) => ({ key, value: { stringValue } });
    const receive = Object.values(cowork).find(f => typeof f === 'function' && /ingest|process/i.test(f.name)) as (p: unknown) => Promise<unknown>;
    await receive({ resourceLogs: [{ resource: { attributes: [attr('service.name', 'cowork')] }, scopeLogs: [{ logRecords: [T0 + 1, T0 + 41].map((s, i) => ({
      timeUnixNano: `${s}000000000`,
      attributes: [attr('event.name', 'user_prompt'), attr('user.email', EMAIL), attr('user.id', 'z'.repeat(64)), attr('session.id', 'otel-go'), attr('prompt.id', `go-${i}`), attr('prompt', 'go on')],
    })) }] }] });
    const rows = await q(`SELECT source, session_id, prompt_id, reply_opening FROM cowork_messages WHERE message_type = 'cowork_user_message' ORDER BY occurred_at`);
    expect(rows).toEqual([
      { source: 'otel', session_id: 'otel-go', prompt_id: 'go-0', reply_opening: 'First.' },
      { source: 'otel', session_id: 'otel-go', prompt_id: 'go-1', reply_opening: 'Second.' },
    ]);
  });

  it('a Cowork session OTel saw as <REDACTED>: words filled into OTel rows; an unmatched API prompt is dropped', async () => {
    await otelPrompt('o1', 'cowork', T0 + 2, '<REDACTED>');
    await otelPrompt('o2', 'cowork', T0 + 61, '<REDACTED>');
    const msgs = [
      msg('user', T0, text('Summarise the supplier contract')),
      msg('assistant', T0 + 4, text('The contract runs for three years.'), 'claude-sonnet-5'),
      msg('user', T0 + 30, text('Approach this as the design lead and critique the layout')), // no OTel prompt near it
      msg('user', T0 + 60, text('card 4111 1111 1111 1111 on file')),
      msg('assistant', T0 + 64, text('I will not store that.'), 'claude-sonnet-5'),
    ];
    const r = await sync.syncSession(db, 'remote', session('cse_2', 'cowork_remote'), 'cowork', msgs, FLOOR);
    expect(r).toMatchObject({ prompts: 0, filled: 2, otelSeen: true });

    const rows = await q(`SELECT id, source, content_full, flagged, flag_reason, compliance_message_id, reply_opening FROM cowork_messages ORDER BY occurred_at`);
    expect(rows).toHaveLength(2);
    expect(rows.every(x => x.source === 'otel' && x.compliance_message_id)).toBe(true);
    expect(rows[0].content_full).toBe('Summarise the supplier contract');
    expect(rows[0].reply_opening).toBe('The contract runs for three years.');
    expect(rows[1].content_full).toBe('card 4111 1111 1111 1111 on file');
    expect(Number(rows[1].flagged)).toBe(1);

    // Again: already linked, nothing refilled.
    const again = await sync.syncSession(db, 'remote', session('cse_2', 'cowork_remote'), 'cowork', msgs, FLOOR);
    expect(again.filled).toBe(0);
    expect((await q(`SELECT 1 FROM cowork_messages`)).length).toBe(2);
  });

  it('a Claude Code session OTel saw with words: only the link and the reply; the session hint wins a tie', async () => {
    const sid = '0c9c6b7e-8f43-4f3e-9d0a-1b2c3d4e5f60';
    const localId = 'clls_' + Buffer.from(JSON.stringify({ s: sid, p: 'x' })).toString('base64url');
    await otelPrompt('c-other', 'code', T0 + 3, '<REDACTED>', 'another-session'); // same person, other terminal
    await otelPrompt('c-own', 'code', T0 + 3, '<REDACTED>', sid);
    await otelPrompt('c-words', 'code', T0 + 90, 'run the tests', sid);
    const msgs = [
      msg('user', T0, text('rename the helper')),
      msg('assistant', T0 + 8, text('Renamed in 3 files.'), 'claude-opus-5-5'),
      msg('user', T0 + 88, text('run the tests')),
      msg('assistant', T0 + 95, text('All 42 pass.'), 'claude-opus-5-5'),
      msg('user', T0 + 120, text('Continue from where you left off.')),
    ];
    const r = await sync.syncSession(db, 'local', session(localId, 'claude_code'), 'code', msgs, FLOOR);
    expect(r).toMatchObject({ prompts: 0, filled: 1, replies: 2, otelSeen: true });
    const byId = Object.fromEntries((await q(`SELECT id, content_full, reply_opening FROM cowork_messages`)).map(x => [x.id, x]));
    expect(byId['c-own'].content_full).toBe('rename the helper');
    expect(byId['c-other'].content_full).toBe('<REDACTED>');
    expect(byId['c-words'].content_full).toBe('run the tests');
    expect(byId['c-words'].reply_opening).toBe('All 42 pass.');
  });

  it('a spec-driven command hidden in telemetry is recorded once the sync brings its words', async () => {
    const sid = '3c9c6b7e-8f43-4f3e-9d0a-1b2c3d4e5f63';
    const localId = 'clls_' + Buffer.from(JSON.stringify({ s: sid })).toString('base64url');
    await otelPrompt('c-spec', 'code', T0 + 3, '<REDACTED>', sid);
    await sync.syncSession(db, 'local', session(localId, 'claude_code'), 'code', [msg('user', T0, text('/speckit-plan Use Vite')), msg('assistant', T0 + 8, text('Planned.'), 'claude-opus-5-5')], FLOOR);
    expect(await q(`SELECT session_id, approach, step, feature FROM code_spec_steps`)).toEqual([{ session_id: sid, approach: 'spec-kit', step: 'plan', feature: '' }]);
  });

  it('a Claude Code session carried on weeks later with telemetry off: the same words on both sides are two prompts', async () => {
    const sid = '1d9c6b7e-8f43-4f3e-9d0a-1b2c3d4e5f61';
    const localId = 'clls_' + Buffer.from(JSON.stringify({ s: sid })).toString('base64url');
    const then = T0 - 40 * 86400;
    await otelPrompt('w-old', 'code', then, 'run the tests', sid);
    await q(`UPDATE cowork_messages SET ingested_at = $1`, then + 5); // received as it was sent: that clock was right
    const msgs = [msg('user', T0, text('run the tests')), msg('assistant', T0 + 9, text('All pass.'), 'claude-opus-5-5')];
    const r = await sync.syncSession(db, 'local', session(localId, 'claude_code'), 'code', msgs, FLOOR);
    expect(r).toMatchObject({ prompts: 1, filled: 0 });
    expect((await q(`SELECT source, reply_opening FROM cowork_messages ORDER BY occurred_at`))).toEqual([{ source: 'otel', reply_opening: null }, { source: 'compliance', reply_opening: 'All pass.' }]);
  });

  it('text an app added stays out when the session is read again and OTel has much more in it', async () => {
    await config.setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
    await otelPrompt('g1', 'cowork', T0 + 1, '<REDACTED>');
    await otelPrompt('g2', 'cowork', T0 + 61, '<REDACTED>');
    const first = [
      msg('user', T0, text('Plan the offsite')), msg('assistant', T0 + 4, text('Here is a plan.'), 'claude-sonnet-5'),
      msg('user', T0 + 30, text('Act as the travel desk and check every booking')), // an app's text: OTel sent no prompt
      msg('user', T0 + 60, text('Add a budget')), msg('assistant', T0 + 64, text('Added.'), 'claude-sonnet-5'),
    ];
    let messages = first, updated = T0 + 100;
    const originalFetch = global.fetch;
    global.fetch = vi.fn(async (url: string | URL) => {
      const u = url.toString();
      const data = u.includes('/messages') ? messages : u.includes('/remote?') ? [session('cse_twice', 'cowork_remote', updated)] : [];
      return { ok: true, status: 200, json: async () => ({ data, next_page: null }), text: async () => '' };
    }) as unknown as typeof fetch;
    const stored = async () => (await q(`SELECT content_full FROM cowork_messages WHERE content_full <> '<REDACTED>' ORDER BY occurred_at`)).map(r => r.content_full);
    try {
      expect((await sync.runSessionSync()).errors).toEqual([]);
      expect(await stored()).toEqual(['Plan the offsite', 'Add a budget']);
      // It went on: one more prompt, and six notes Claude wrote to itself, which OTel sends as redacted prompts.
      for (let i = 0; i < 6; i++) await otelPrompt(`g-note${i}`, 'cowork', T0 + 200 + i * 20, '<REDACTED>');
      await otelPrompt('g3', 'cowork', T0 + 901, '<REDACTED>');
      messages = [...first, msg('user', T0 + 900, text('Book it')), msg('assistant', T0 + 905, text('Booked.'), 'claude-sonnet-5')];
      updated = T0 + 1000;
      await sync.runSessionSync();
      expect(await stored()).toEqual(['Plan the offsite', 'Add a budget', 'Book it']);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('a prompt too old for the last read is still stored once the hub reads further back', async () => {
    await otelPrompt('f1', 'cowork', T0 + 61, '<REDACTED>');
    await otelPrompt('f2', 'cowork', T0 + 121, '<REDACTED>');
    const msgs = [msg('user', T0 - 5000, text('Before telemetry was on')), msg('user', T0 + 60, text('One')), msg('user', T0 + 90, text('From the app')), msg('user', T0 + 120, text('Two'))];
    // The last read looked back to T0 only, and left the app's text out.
    await sync.syncSession(db, 'remote', session('cse_far', 'cowork_remote'), 'cowork', msgs, FLOOR, { from: T0, to: T0 + 200 });
    expect((await q(`SELECT content_full FROM cowork_messages ORDER BY occurred_at`)).map(r => r.content_full)).toEqual(['Before telemetry was on', 'One', 'Two']);
  });

  it('runSessionSync: skips active sessions, sessions already read and other products; moves the cursor', async () => {
    await config.setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
    const calls: string[] = [];
    const sessions = {
      remote: [session('cse_a', 'cowork_remote'), session('cse_live', 'cowork_remote', NOW - 30)],
      local: [session('clls_x', 'office_agents/excel'), session('clls_y', 'cowork')],
    };
    const originalFetch = global.fetch;
    global.fetch = vi.fn(async (url: string | URL) => {
      const u = url.toString();
      calls.push(u);
      const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
      if (/\/apps\/sessions\/(remote|local)\?/.test(u)) {
        const fam = u.includes('/remote?') ? 'remote' : 'local';
        return ok({ data: sessions[fam], next_page: null });
      }
      if (u.includes('/messages')) return ok({ data: [msg('user', T0, text('a prompt for ' + u.split('/')[8]))], next_page: null });
      throw new Error('unexpected ' + u);
    }) as unknown as typeof fetch;
    try {
      const r = await sync.runSessionSync();
      expect(r.errors).toEqual([]);
      expect(r.sessionsRead).toBe(2);
      expect(r.prompts).toBe(2);
      const listRemote = calls.find(c => c.includes('/sessions/remote?'))!;
      expect(listRemote).toContain('order_by=updated_at');
      expect(calls.find(c => c.includes('/sessions/local?'))).not.toContain('order_by');
      expect(calls.filter(c => c.includes('/messages')).map(c => c.split('/')[8])).toEqual(['cse_a', 'clls_y']);
      expect(await config.getConfigValue('complianceSessionRemoteCursor')).not.toBe('');

      // Second run: both already read at the same updated_at, so no messages call.
      calls.length = 0;
      await config.setConfigValue('complianceSessionRemoteCursor', '');
      await config.setConfigValue('complianceSessionLocalCursor', '');
      const r2 = await sync.runSessionSync();
      expect(r2.sessionsRead).toBe(0);
      expect(calls.filter(c => c.includes('/messages'))).toEqual([]);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('OTel arriving after the sync takes the stored prompt over; assistant_response stores the reply', async () => {
    await config.setConfigValue('complianceAccessKey', 'sk-ant-api01-test');
    link.resetComplianceKeyCheck();
    const msgs = [msg('user', T0, text('explain the failing job'))];
    await sync.syncSession(db, 'local', session('clls_late', 'claude_code'), 'code', msgs, FLOOR);
    expect((await q(`SELECT source FROM cowork_messages`))[0].source).toBe('compliance');

    const attr = (key: string, v: string) => ({ key, value: { stringValue: v } });
    const rec = (event: string, at: number, extra: Record<string, string>) => ({
      timeUnixNano: `${at}000000000`,
      attributes: [attr('event.name', event), attr('user.email', EMAIL), attr('user.id', 'i'.repeat(64)), attr('session.id', 'late-sess'), attr('prompt.id', 'p-late'),
        ...Object.entries(extra).map(([key, v]) => attr(key, v))],
    });
    const res = await code.processCodeOtlpLogs({
      resourceLogs: [{ resource: { attributes: [attr('service.name', 'claude-code')] }, scopeLogs: [{ logRecords: [
        rec('user_prompt', T0 + 1, { prompt: '<REDACTED>' }),
        rec('assistant_response', T0 + 20, { response: 'The job fails because the cache key changed.', model: 'claude-sonnet-5', agent_id: 'a1b2' }),
        rec('assistant_response', T0 + 30, { response: 'It fails on a stale cache key; clear it and rerun.', model: 'claude-sonnet-5' }),
      ] }] }],
    });
    expect(res.errors).toEqual([]);
    const rows = await q(`SELECT source, session_id, prompt_id, content_full, reply_opening FROM cowork_messages`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: 'otel', session_id: 'late-sess', prompt_id: 'p-late', content_full: 'explain the failing job' });
    expect(rows[0].reply_opening).toBe('It fails on a stale cache key; clear it and rerun.');
  });

  it('Cowork OTel without a Compliance key never looks for a twin', async () => {
    const attr = (key: string, v: string) => ({ key, value: { stringValue: v } });
    const res = await cowork.processOtlpLogs({
      resourceLogs: [{ resource: { attributes: [attr('service.name', 'cowork')] }, scopeLogs: [{ logRecords: [{
        timeUnixNano: `${T0}000000000`,
        attributes: [attr('event.name', 'user_prompt'), attr('user.email', EMAIL), attr('user.id', 'j'.repeat(64)), attr('session.id', 's'), attr('prompt.id', 'p'), attr('prompt', 'hello')],
      }] }] }],
    });
    expect(res.errors).toEqual([]);
    expect((await q(`SELECT source FROM cowork_messages`)).map(r => r.source)).toEqual(['otel']);
  });
});
