// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// How Claude's answers landed: the hourly judge and the figures read from it,
// on Postgres with the Anthropic SDK mocked.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@anthropic-ai/sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(function () { return ({ messages: { create: mockCreate } }); }),
    __mockCreate: mockCreate,
  };
});

let sql: TestSql;
let cleanup: () => Promise<void>;
let mockCreate: ReturnType<typeof vi.fn>;
let setConfigValue: typeof import('@/lib/config').setConfigValue;
let job: typeof import('@/lib/pulse/reply-outcomes');
let summary: typeof import('@/lib/pulse/reply-outcomes-summary');

const NOW = 1_790_000_000;
const HOUR = 3600;

/** A fake judge: for every session in the request, every listed turn, the outcome `pick` gives from the prompt after it. */
function judgeBy(pick: (nextPrompt: string) => { outcome: string; reason?: string; note?: string }) {
  return async (args: { messages: Array<{ content: string }> }) => {
    const sessions = args.messages[0].content.split('\n\n---\n\n').map(block => {
      const id = /session_id: (\S+)/.exec(block)![1];
      const prompts = [...block.matchAll(/Prompt (\d+):\n<untrusted_text>\n([\s\S]*?)\n<\/untrusted_text>/g)].map(m => ({ n: Number(m[1]), text: m[2] }));
      const turns = prompts.slice(0, -1).map((p, i) => {
        const r = pick(prompts[i + 1].text);
        return { n: p.n, outcome: r.outcome, reason: r.reason ?? 'none', note: r.note ?? '' };
      });
      return { id, turns };
    });
    return { content: [{ type: 'text', text: JSON.stringify({ sessions }) }], stop_reason: 'end_turn' };
  };
}
const byWords = judgeBy(next => (/^no,/i.test(next)
  ? { outcome: 'after_correction', reason: 'requirement_mismatch', note: 'used the wrong client account' }
  : /forget it/i.test(next) ? { outcome: 'gave_up', reason: 'answer_wrong', note: 'the generated query failed' } : { outcome: 'first_time' }));

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  ({ setConfigValue } = await import('@/lib/config'));
  job = await import('@/lib/pulse/reply-outcomes');
  summary = await import('@/lib/pulse/reply-outcomes-summary');
  const mod = await import('@anthropic-ai/sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockCreate = (mod as any).__mockCreate;
});
afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`DELETE FROM reply_outcome_sessions; DELETE FROM cowork_messages; DELETE FROM users;`);
  mockCreate.mockReset();
  mockCreate.mockImplementation(byWords);
  await setConfigValue('anthropicAiApiKey', 'sk-test');
  await setConfigValue('replyOutcomesEnabled', 'true');
  await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@t.local'), ('u2', 'u2@t.local')`);
});

async function session(id: string, surface: 'code' | 'cowork', userId: string, lastAt: number, prompts: string[], opts: { replies?: boolean; source?: string; product?: string | null } = {}) {
  const type = surface === 'code' ? 'code_user_message' : 'cowork_user_message';
  for (const [i, p] of prompts.entries()) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source, product)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`${id}-m${i}`, id, userId, type, surface, p, lastAt - (prompts.length - 1 - i) * 60,
      opts.replies === false ? null : `Here is answer ${i + 1}`, opts.source ?? 'otel', opts.product ?? null]);
  }
}

describe('runReplyOutcomeJob', () => {
  it('judges a quiet session and writes each answer\u2019s outcome on its prompt', async () => {
    await session('s1', 'code', 'u1', NOW - 3 * HOUR, ['Add a login page', 'No, use the other client', 'Looks good, now tests', 'Thanks']);
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r).toMatchObject({ sessions: 1, judged: 1, failed: 0, answers: 3 });
    const rows = await sql.all<{ id: string; reply_outcome: string | null; miss_reason: string | null; miss_note: string | null }>(
      `SELECT id, reply_outcome, miss_reason, miss_note FROM cowork_messages WHERE session_id = 's1' ORDER BY occurred_at`);
    expect(rows.map(x => x.reply_outcome)).toEqual(['after_correction', 'first_time', 'first_time', null]);
    expect(rows[0].miss_reason).toBe('requirement_mismatch');
    expect(rows[0].miss_note).toBe('used the wrong client account');
    const s = await sql.get<{ status: string; turns: number; judged: number }>(`SELECT status, turns, judged FROM reply_outcome_sessions WHERE session_id = 's1'`);
    expect(s).toMatchObject({ status: 'judged', turns: 4, judged: 3 });
    // Nothing new: not read again.
    mockCreate.mockClear();
    expect((await job.runReplyOutcomeJob(NOW)).sessions).toBe(0);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('skips sessions still active, with one prompt, with no reply openings, and Claude in Office rows', async () => {
    await session('active', 'code', 'u1', NOW - 10 * 60, ['a', 'b']);
    await session('single', 'code', 'u1', NOW - 3 * HOUR, ['only one']);
    await session('noreply', 'cowork', 'u1', NOW - 3 * HOUR, ['a', 'b'], { replies: false });
    await session('excel', 'cowork', 'u1', NOW - 3 * HOUR, ['a', 'b'], { product: 'excel' });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ sessions: 0 });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('judges ChatGPT and Codex sessions, named as such, and leaves them out when their switches are off', async () => {
    await session('gpt', 'cowork', 'u1', NOW - 3 * HOUR, ['Draft the memo', 'No, shorter'], { source: 'chatgpt_chat' });
    await session('cdx', 'code', 'u1', NOW - 3 * HOUR, ['Fix the test', 'Thanks'], { source: 'codex' });
    await setConfigValue('pulseClassifyChatgpt', 'false');
    await setConfigValue('codeClassifyCodex', 'false');
    expect((await job.runReplyOutcomeJob(NOW)).sessions).toBe(0);
    await setConfigValue('pulseClassifyChatgpt', 'true');
    await setConfigValue('codeClassifyCodex', 'true');
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r).toMatchObject({ sessions: 2, judged: 2 });
    const sent = mockCreate.mock.calls.map(c => (c[0] as { messages: Array<{ content: string }> }).messages[0].content).join('\n');
    expect(sent).toContain('tool: ChatGPT');
    expect(sent).toContain('tool: Codex');
    const src = await sql.all<{ session_id: string; source: string }>(`SELECT session_id, source FROM reply_outcome_sessions ORDER BY session_id`);
    expect(src).toEqual([{ session_id: 'cdx', source: 'codex' }, { session_id: 'gpt', source: 'chatgpt_chat' }]);
    const { getReplyOutcomes } = summary;
    expect((await getReplyOutcomes({ surface: 'cowork', sinceS: NOW - 86_400 * 30, vendor: 'openai' })).answers).toBe(1);
    expect((await getReplyOutcomes({ surface: 'cowork', sinceS: NOW - 86_400 * 30, vendor: 'claude' })).answers).toBe(0);
  });

  it('judges a session again when it has new prompts', async () => {
    await session('s2', 'cowork', 'u1', NOW - 5 * HOUR, ['Draft the memo', 'Shorter please']);
    await job.runReplyOutcomeJob(NOW);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
      VALUES ('s2-m9', 's2', 'u1', 'cowork_user_message', 'cowork', 'Forget it, I will write it', ?, 'ok', 'otel')`, [NOW - 3 * HOUR]);
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r.judged).toBe(1);
    const rows = await sql.all<{ reply_outcome: string | null }>(`SELECT reply_outcome FROM cowork_messages WHERE session_id = 's2' ORDER BY occurred_at`);
    expect(rows.map(x => x.reply_outcome)).toEqual(['first_time', 'gave_up', null]);
  });

  it('counts an attempt when a session is missing from the reply, and stops after three', async () => {
    await session('s3', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ sessions: [] }) }], stop_reason: 'end_turn' });
    for (let i = 0; i < 4; i++) await job.runReplyOutcomeJob(NOW);
    expect(mockCreate).toHaveBeenCalledTimes(3);
    const s = await sql.get<{ status: string; attempts: number }>(`SELECT status, attempts FROM reply_outcome_sessions WHERE session_id = 's3'`);
    expect(s).toMatchObject({ status: 'failed', attempts: 3 });
  });

  it('stops the run on a model-call error and counts no attempt', async () => {
    await session('s4', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    mockCreate.mockRejectedValue(new Error('overloaded'));
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r.apiError).toBe('overloaded');
    expect(await sql.get(`SELECT 1 FROM reply_outcome_sessions WHERE session_id = 's4'`)).toBeUndefined();
  });

  it('does nothing when switched off', async () => {
    await session('s5', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    await setConfigValue('replyOutcomesEnabled', 'false');
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ sessions: 0 });
    expect(mockCreate).not.toHaveBeenCalled();
  });
});

describe('a large backlog', () => {
  it('reads every waiting session in one run, once each, and says when time ran out', async () => {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
      SELECT 'b' || n || '-' || p, 'b' || n, 'u1', 'code_user_message', 'code', 'prompt ' || p, ? - n * 60 + p, 'ok', 'otel'
      FROM generate_series(1, 450) n, generate_series(1, 2) p`, [NOW - 3 * HOUR]);
    let calls = 0;
    mockCreate.mockImplementation(async args => { calls++; return byWords(args); });
    const part = await job.runReplyOutcomeJob(NOW, () => calls < 10);
    expect(part.more).toBe(true);
    expect(part.judged).toBeLessThan(450);
    const rest = await job.runReplyOutcomeJob(NOW);
    expect(rest).toMatchObject({ more: false, failed: 0 });
    expect(part.judged + rest.judged).toBe(450);
  });
});

describe('switching the judge off', () => {
  afterAll(async () => { await setConfigValue('codePulseEnabled', 'true'); await setConfigValue('pulseEnabled', 'true'); });

  it('sends nothing more once switched off part way through a run', async () => {
    for (let i = 0; i < 80; i++) await session(`o${i}`, 'code', 'u1', NOW - (3 + i) * HOUR, ['a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { await setConfigValue('replyOutcomesEnabled', 'false'); return byWords(args); });
    const r = await job.runReplyOutcomeJob(NOW);
    // Only the calls already on their way when it was switched off.
    expect(mockCreate.mock.calls.length).toBeLessThanOrEqual(6);
    expect(r.judged).toBe(8 * mockCreate.mock.calls.length);
    expect(r.more).toBe(false);
  });

  it('sends no more ChatGPT sessions once those are switched off part way through a run', async () => {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
      SELECT 'g' || n || '-' || p, 'g' || n, 'u1', 'cowork_user_message', 'cowork', 'prompt ' || p, ? - n * 60 + p, 'ok', 'chatgpt_chat' FROM generate_series(1, 450) n, generate_series(1, 2) p`, [NOW - 3 * HOUR]);
    await setConfigValue('replyOutcomesEnabled', 'true');
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { await setConfigValue('pulseClassifyChatgpt', 'false'); return byWords(args); });
    const r = await job.runReplyOutcomeJob(NOW);
    await setConfigValue('pulseClassifyChatgpt', 'true');
    expect(r.judged).toBe(200); // the sessions already being read
  });

  it('stores nothing about someone erased while Claude was reading', async () => {
    await setConfigValue('replyOutcomesEnabled', 'true');
    await session('gone', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { await sql.run(`DELETE FROM cowork_messages WHERE session_id = 'gone'`); return byWords(args); });
    await job.runReplyOutcomeJob(NOW);
    expect(await sql.get(`SELECT 1 FROM reply_outcome_sessions WHERE session_id = 'gone'`)).toBeUndefined();
  });

  it('leaves out a page that is switched off', async () => {
    await session('c', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    await session('w', 'cowork', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    await setConfigValue('codePulseEnabled', 'false');
    expect((await job.findOutcomeCandidates(NOW)).map(c => c.session_id)).toEqual(['w']);
    await setConfigValue('pulseEnabled', 'false');
    expect(await job.findOutcomeCandidates(NOW)).toEqual([]);
    await setConfigValue('codePulseEnabled', 'true'); await setConfigValue('pulseEnabled', 'true');
  });
});

describe('sessions the judge cannot read', () => {
  const refusal = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
  const outcomes = async (id: string) => (await sql.all<{ reply_outcome: string | null }>(`SELECT reply_outcome FROM cowork_messages WHERE session_id = ? ORDER BY occurred_at, seq`, [id])).map(r => r.reply_outcome);

  it('one refused session costs only itself', async () => {
    await session('bad', 'code', 'u1', NOW - 3 * HOUR, ['POISON', 'b']);
    for (let i = 0; i < 20; i++) await session(`good${i}`, 'code', 'u1', NOW - (4 + i) * HOUR, ['a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      if (args.messages[0].content.includes('POISON')) throw refusal(400);
      return byWords(args);
    });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 20, failed: 1 });
    await job.runReplyOutcomeJob(NOW); await job.runReplyOutcomeJob(NOW); // alone now: refused, but nothing proves the key works
    expect(await sql.get(`SELECT status FROM reply_outcome_sessions WHERE session_id = 'bad'`)).toEqual({ status: 'failed' });
  });

  it('one bad session in every batch costs only those sessions', async () => {
    for (let i = 0; i < 24; i++) await session(`e${String(i).padStart(2, '0')}`, 'code', 'u1', NOW - (3 + i) * HOUR, [i % 8 === 0 ? 'POISON' : 'a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      if (args.messages[0].content.includes('POISON')) throw refusal(400);
      return byWords(args);
    });
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r).toMatchObject({ judged: 21, failed: 3 });
    expect(r.apiError).toBeUndefined();
  });

  it('reads every session when a few are refused before the others are answered', async () => {
    for (let i = 0; i < 120; i++) await session(`q${String(i).padStart(3, '0')}`, 'code', 'u1', NOW - 3 * HOUR - i * 60, [i < 24 && i % 8 === 0 ? 'POISON' : 'a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      if (args.messages[0].content.includes('POISON')) throw refusal(400);
      await new Promise(res => setTimeout(res, 30));
      return byWords(args);
    });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 117, failed: 3, more: false });
  });

  it('charges nobody when the credit is gone by the end of a small run', async () => {
    for (let i = 0; i < 10; i++) await session(`z${i}`, 'code', 'u1', NOW - (3 + i) * HOUR, ['a', 'b']);
    let calls = 0;
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { if (++calls > 1) throw refusal(400); return byWords(args); });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 8, failed: 0, apiError: 'HTTP 400' });
  });

  it('counts no attempt when every call is refused, as with a wrong model or no credit', async () => {
    for (let i = 0; i < 30; i++) await session(`x${i}`, 'code', 'u1', NOW - (3 + i) * HOUR, ['a', 'b']);
    mockCreate.mockRejectedValue(refusal(400));
    const r = await job.runReplyOutcomeJob(NOW);
    expect(r).toMatchObject({ judged: 0, failed: 0, apiError: 'HTTP 400' });
    expect(mockCreate.mock.calls.length).toBeLessThan(15); // four batches, then eight one at a time
    expect(await sql.all(`SELECT 1 FROM reply_outcome_sessions`)).toEqual([]);
  });

  it('stops, counts no attempt and says so when the credit runs out part way', async () => {
    for (let i = 0; i < 48; i++) await session(`c${String(i).padStart(2, '0')}`, 'code', 'u1', NOW - (3 + i) * HOUR, ['a', 'b']);
    let calls = 0;
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { if (++calls > 1) throw refusal(400); return byWords(args); });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 8, failed: 0, apiError: 'HTTP 400' });
    expect(calls).toBeLessThan(18); // six at once, one at a time until eight are refused, and one check
  });

  it('gets past a run of sessions that are each refused', async () => {
    for (let i = 0; i < 8; i++) await session(`p${i}`, 'code', 'u1', NOW - 3 * HOUR - i, ['POISON', 'b']);
    for (let i = 0; i < 8; i++) await session(`g${i}`, 'code', 'u1', NOW - (5 + i) * HOUR, ['a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => { if (args.messages[0].content.includes('POISON')) throw refusal(400); return byWords(args); });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 8, failed: 8 });
  });

  it('keeps an earlier verdict the new reply leaves out', async () => {
    await session('part', 'code', 'u1', NOW - 5 * HOUR, ['a', 'No, b', 'c']);
    await job.runReplyOutcomeJob(NOW);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source) VALUES ('part-n', 'part', 'u1', 'code_user_message', 'code', 'd', ?, 'ok', 'otel')`, [NOW - 3 * HOUR]);
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ sessions: [{ id: 'part', turns: [{ n: 3, outcome: 'first_time', reason: 'none', note: '' }] }] }) }], stop_reason: 'end_turn' });
    await job.runReplyOutcomeJob(NOW);
    expect(await outcomes('part')).toEqual(['after_correction', 'first_time', 'first_time', null]);
  });

  it('never sends or judges text retention has removed', async () => {
    await session('gone', 'code', 'u1', NOW - 5 * HOUR, ['a', 'No, b', 'c']);
    await job.runReplyOutcomeJob(NOW);
    const { STRIPPED_MARKER } = await import('@/lib/retention/marker');
    await sql.run(`UPDATE cowork_messages SET content_full = ?, content_preview = ? WHERE id IN ('gone-m0', 'gone-m1')`, [STRIPPED_MARKER, STRIPPED_MARKER]);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source) VALUES ('gone-n', 'gone', 'u1', 'code_user_message', 'code', 'd', ?, 'ok', 'otel')`, [NOW - 3 * HOUR]);
    mockCreate.mockClear();
    await job.runReplyOutcomeJob(NOW);
    expect(JSON.stringify(mockCreate.mock.calls)).not.toContain('retention policy');
    expect(await outcomes('gone')).toEqual(['after_correction', 'first_time', 'first_time', null]);
  });

  it('reads sessions one at a time when a reply comes back cut off', async () => {
    await session('l1', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b']);
    await session('l2', 'code', 'u1', NOW - 4 * HOUR, ['a', 'b']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) =>
      (args.messages[0].content.includes('Judge these 2') ? { content: [{ type: 'text', text: '{"sess' }], stop_reason: 'max_tokens' } : byWords(args)));
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ sessions: 2, judged: 2, failed: 0 });
  });

  it('does not judge an answer from a prompt it cannot read, and makes no call for a session of them', async () => {
    await session('red', 'code', 'u1', NOW - 3 * HOUR, ['<REDACTED>', '<REDACTED>', '<REDACTED>']);
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 1, answers: 0 });
    expect(mockCreate).not.toHaveBeenCalled();
    expect((await job.runReplyOutcomeJob(NOW)).sessions).toBe(0);
    await session('mix', 'code', 'u1', NOW - 3 * HOUR, ['Fix it', '<REDACTED>', 'No, the other one']);
    await job.runReplyOutcomeJob(NOW);
    expect(await outcomes('mix')).toEqual([null, 'after_correction', null]);
  });

  it("reads past Claude Code's own notes to what the person said next", async () => {
    await session('note', 'code', 'u1', NOW - 3 * HOUR, ['Fix it', '<task-notification>\ndone', 'No, that is wrong']);
    await job.runReplyOutcomeJob(NOW);
    expect(await outcomes('note')).toEqual(['after_correction', null, null]);
  });

  it('treats a reply with no turns as a failed attempt and keeps the earlier verdicts', async () => {
    await session('e', 'code', 'u1', NOW - 5 * HOUR, ['a', 'No, b', 'c']);
    await job.runReplyOutcomeJob(NOW);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
      VALUES ('e-new', 'e', 'u1', 'code_user_message', 'code', 'd', ?, 'ok', 'otel')`, [NOW - 3 * HOUR]);
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: JSON.stringify({ sessions: [{ id: 'e', turns: [] }] }) }], stop_reason: 'end_turn' });
    expect(await job.runReplyOutcomeJob(NOW)).toMatchObject({ judged: 0, failed: 1 });
    expect(await outcomes('e')).toEqual(['after_correction', 'first_time', null, null]);
  });

  it('keeps the verdicts of a long session\u2019s middle when it grows', async () => {
    await session('long', 'code', 'u1', NOW - 9 * HOUR, Array.from({ length: 50 }, (_, i) => `step ${i}`));
    await job.runReplyOutcomeJob(NOW);
    expect((await outcomes('long')).filter(Boolean)).toHaveLength(49);
    for (let i = 0; i < 40; i++) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
        VALUES (?, 'long', 'u1', 'code_user_message', 'code', ?, ?, 'ok', 'otel')`, [`long-n${i}`, `more ${i}`, NOW - 5 * HOUR + i]);
    }
    await job.runReplyOutcomeJob(NOW);
    expect((await outcomes('long')).filter(Boolean)).toHaveLength(49 + 39); // the 50th answer fell in the unread middle
  });

  it('reads two prompts of the same second in the order they came', async () => {
    for (const [id, text] of [['z', 'first'], ['a', 'No, second'], ['m', 'third']]) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
        VALUES (?, 'same', 'u1', 'code_user_message', 'code', ?, ?, 'ok', 'otel')`, [id, text, NOW - 3 * HOUR]);
    }
    await job.runReplyOutcomeJob(NOW);
    expect(await outcomes('same')).toEqual(['after_correction', 'first_time', null]);
  });

  it('never sends half an emoji', async () => {
    await session('emoji', 'code', 'u1', NOW - 3 * HOUR, [`${'x'.repeat(999)}\u{1F600} and more`, 'b']);
    await job.runReplyOutcomeJob(NOW);
    expect((mockCreate.mock.calls[0][0] as { messages: Array<{ content: string }> }).messages[0].content.isWellFormed()).toBe(true);
  });

  it('counts answers that could not be judged from the same 30 days as the answers', async () => {
    await session('span', 'code', 'u1', NOW - 3 * HOUR, ['recent one', 'recent two']);
    for (let i = 0; i < 60; i++) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_opening, source)
        VALUES (?, 'span', 'u1', 'code_user_message', 'code', 'old', ?, 'ok', 'otel')`, [`span-old${i}`, NOW - 40 * 86_400 + i]);
    }
    await session('single', 'code', 'u1', NOW - 5 * HOUR, ['only one']);
    await session('live', 'code', 'u1', NOW - 60, ['just asked']);
    await job.runReplyOutcomeJob(NOW);
    expect(await summary.getReplyOutcomes({ surface: 'code', sinceS: NOW - 30 * 86_400, nowS: NOW })).toMatchObject({ answers: 1, notJudged: 2 });
  });
});

describe('getReplyOutcomes and getPersonMisses', () => {
  it('says why nothing has been judged, so nobody waits for what cannot come', async () => {
    const { noneYet } = await import('@/components/pulse/ReplyOutcomesPanel');
    const none = async (userId: string) => (await summary.getReplyOutcomes({ surface: 'code', sinceS: NOW - 30 * 86_400, userIds: [userId], nowS: NOW })).none;
    await session('nr', 'code', 'u1', NOW - 3 * HOUR, ['a', 'b'], { replies: false });
    expect(await none('u1')).toBe('no_replies');
    await session('o1', 'code', 'u2', NOW - 3 * HOUR, ['only one']);
    await session('o2', 'code', 'u2', NOW - 4 * HOUR, ['only one']);
    expect(await none('u2')).toBe('one_prompt');
    await session('w', 'code', 'u2', NOW - 60, ['a', 'b']);
    expect(await none('u2')).toBe('waiting');
    await sql.run(`INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
      VALUES ('w', 'code', 'otel', 'u2', ?, 2, 0, 'failed', 3, 'm', ?)`, [NOW - 60, NOW]);
    expect(await none('u2')).toBe('not_read');
    await sql.run(`UPDATE cowork_messages SET reply_outcome = 'first_time' WHERE id = 'w-m0'`);
    expect(await none('u2')).toBeNull();
    // Only a session still to be read is worth waiting for.
    expect(noneYet('waiting', 'Codex')).toContain('two hours');
    expect(noneYet('no_replies', 'Codex')).toBe('No replies are stored for Codex, so there are no answers to judge.');
    expect(noneYet('one_prompt', 'Codex')).not.toContain('two hours');
  });

  it('says judging is switched off, not to wait, where an admin has switched it off', async () => {
    const { noneYet } = await import('@/components/pulse/ReplyOutcomesPanel');
    const none = async (surface: 'code' | 'cowork', vendor: 'all' | 'openai') => (await summary.getReplyOutcomes({ surface, vendor, sinceS: NOW - 30 * 86_400, nowS: NOW })).none;
    await session('cdx', 'code', 'u1', NOW - 60, ['a', 'b'], { source: 'codex' });
    await session('gpt', 'cowork', 'u1', NOW - 60, ['a', 'b'], { source: 'chatgpt_chat' });
    expect(await none('code', 'openai')).toBe('waiting');
    await setConfigValue('codeClassifyCodex', 'false');
    expect(await none('code', 'openai')).toBe('switched_off');
    expect(await none('cowork', 'openai')).toBe('waiting');
    await setConfigValue('pulseClassifyChatgpt', 'false');
    expect(await none('cowork', 'openai')).toBe('switched_off');
    // Claude Code's own unread session is still worth waiting for.
    await session('cc', 'code', 'u1', NOW - 60, ['a', 'b']);
    expect(await none('code', 'all')).toBe('waiting');
    await setConfigValue('codeClassifyCodex', 'true');
    await setConfigValue('pulseClassifyChatgpt', 'true');
    expect(noneYet('switched_off', 'Claude Code and Codex', 'Codex')).toBe('Judging is switched off for Codex.');
  });

  it('adds up outcomes per surface and person, and groups the same miss', async () => {
    await session('c1', 'code', 'u1', NOW - 3 * HOUR, ['Fix the build', 'No, the other job', 'ok']);
    await session('c2', 'code', 'u1', NOW - 4 * HOUR, ['Fix the build', 'No, the other job', 'ok']);
    await session('c3', 'code', 'u2', NOW - 5 * HOUR, ['Write a test', 'Next one', 'ok']);
    await session('w1', 'cowork', 'u2', NOW - 3 * HOUR, ['Summarise this', 'Forget it, I will do it']);
    await job.runReplyOutcomeJob(NOW);
    const since = NOW - 30 * 86_400;

    const code = await summary.getReplyOutcomes({ surface: 'code', sinceS: since });
    expect(code.answers).toBe(6);
    expect(code.byOutcome).toMatchObject({ first_time: 4, after_correction: 2, gave_up: 0 });
    expect(code.reasons).toEqual([{ reason: 'requirement_mismatch', label: 'They asked for one thing but needed another', count: 2 }]);
    expect(code.notJudged).toBe(3);

    const cowork = await summary.getReplyOutcomes({ surface: 'cowork', sinceS: since, userIds: ['u2'] });
    expect(cowork).toMatchObject({ answers: 1, missed: 1 });

    const misses = await summary.getPersonMisses({ surface: 'code', sinceS: since, userIds: ['u1'] });
    expect(misses).toHaveLength(1);
    expect(misses[0]).toMatchObject({ times: 2, reason: 'requirement_mismatch', prompt: 'Fix the build', gaveUp: false, tool: 'Claude Code' });
    expect(await summary.getPersonMisses({ surface: 'code', sinceS: since, userIds: ['u2'] })).toEqual([]);
  });
});
