// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The use case session judge (use cases defined by the work),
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
let judge: typeof import('@/lib/usecases/session-judge');
let createUseCase: typeof import('@/lib/usecases/queries').createUseCase;
let updateUseCase: typeof import('@/lib/usecases/queries').updateUseCase;
let weekStart: typeof import('@/lib/pulse/period').weekStart;

const NOW = 1_790_000_000;
const HOUR = 3600;
const DAY = 86400;

function reply(results: Array<{ s: number; p: string[]; why?: string }>, stop = 'end_turn') {
  return { content: [{ type: 'text', text: JSON.stringify({ results: results.map(r => ({ why: 'work', ...r })) }) }], stop_reason: stop };
}

/** A fake model that answers per session from its content, whatever order the sessions come in. */
function answerBy(pick: (sessionText: string) => string[]) {
  return async (args: { messages: Array<{ content: string }> }) => {
    const parts = args.messages[0].content.split(/\nSession (\d+) \(/).slice(1);
    const results: Array<{ s: number; p: string[] }> = [];
    for (let i = 0; i < parts.length; i += 2) results.push({ s: Number(parts[i]), p: pick(parts[i + 1]) });
    return reply(results);
  };
}

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  ({ setConfigValue } = await import('@/lib/config'));
  judge = await import('@/lib/usecases/session-judge');
  ({ createUseCase, updateUseCase } = await import('@/lib/usecases/queries'));
  ({ weekStart } = await import('@/lib/pulse/period'));
  const mod = await import('@anthropic-ai/sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockCreate = (mod as any).__mockCreate;
});
afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`DELETE FROM use_case_session_judgements; DELETE FROM use_case_week_matches; DELETE FROM use_case_activation_weeks;
    DELETE FROM use_case_skill_drafts; DELETE FROM use_cases; DELETE FROM cowork_skill_invocations; DELETE FROM cowork_mcp_invocations;
    DELETE FROM cowork_session_stats; DELETE FROM code_session_stats; DELETE FROM chatgpt_session_time; DELETE FROM codex_actions; DELETE FROM cowork_messages; DELETE FROM cowork_sessions; DELETE FROM admin_users; DELETE FROM users;`);
  mockCreate.mockReset();
  await setConfigValue('useCasesEnabled', 'true');
  await setConfigValue('useCasesSuggestUseContent', 'true');
  await setConfigValue('anthropicAiApiKey', 'sk-test');
  await setConfigValue('useCaseJudgeModel', '');
});

async function user(id: string, dept: string | null) {
  await sql.run(`INSERT INTO users (id, email, department) VALUES (?, ?, ?)`, [id, `${id}@t.local`, dept]);
}
async function coworkSession(id: string, userId: string, firstAt: number, lastAt: number, prompts: string[]) {
  await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id) VALUES (?, ?, ?)`, [id, id, userId]);
  await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, first_event_at, last_event_at, computed_at) VALUES (?, ?, ?, ?, ?)`, [id, userId, firstAt, lastAt, NOW]);
  for (const [i, p] of prompts.entries()) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at)
      VALUES (?, ?, ?, 'cowork_user_message', 'cowork', ?, ?)`, [`${id}-m${i}`, id, userId, p, firstAt + i]);
  }
}
async function codeSession(id: string, userId: string, firstAt: number, lastAt: number, prompts: string[]) {
  await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, ?, ?, ?, ?)`, [id, userId, firstAt, lastAt, NOW]);
  for (const [i, p] of prompts.entries()) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at)
      VALUES (?, ?, ?, 'code_user_message', 'code', ?, ?)`, [`${id}-m${i}`, id, userId, p, firstAt + i]);
  }
}
async function financeUseCase(extra: Record<string, unknown> = {}) {
  return createUseCase({ title: 'Month-end variance commentary', description: 'Finance drafts the board variance commentary each month end.',
    departments: ['Finance'], keywords: ['variance commentary'], status: 'confirmed', ...extra } as never);
}
async function weekRow(ucId: string, wk: number) {
  return sql.get<{ session_count: number; distinct_users: number; matched_messages: number }>(
    `SELECT session_count, distinct_users, matched_messages FROM use_case_activation_weeks WHERE use_case_id = ? AND week_start = ?`, [ucId, wk]);
}
async function matchedSessions(ucId: string) {
  return (await sql.all<{ session_id: string }>(`SELECT session_id FROM use_case_week_matches WHERE use_case_id = ? ORDER BY session_id`, [ucId])).map(r => r.session_id);
}

describe('pure parts', () => {
  it('spreads prompts across the session: first two, middle two, last two', () => {
    expect(judge.spreadPrompts([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual([1, 2, 5, 6, 9, 10]);
    expect(judge.spreadPrompts([1, 2, 3])).toEqual([1, 2, 3]);
  });
  it('the candidate key changes when a use case is reworded, not when the order changes', () => {
    const a = { id: 'a', title: 'A', description: 'x', keywords: ['k'] };
    const b = { id: 'b', title: 'B', description: null, keywords: [] };
    expect(judge.candidateKey([a, b])).toBe(judge.candidateKey([b, a]));
    expect(judge.candidateKey([a, b])).not.toBe(judge.candidateKey([{ ...a, description: 'y' }, b]));
  });
  it('reads the reply by short id, ignores ids it was not given, and leaves out-of-range sessions null', () => {
    const cands = [{ id: 'uc-1', title: 'A', description: null, keywords: [] }, { id: 'uc-2', title: 'B', description: null, keywords: [] }];
    const out = judge.parseJudgeReply(JSON.stringify({ results: [{ s: 1, p: ['U2', 'U9'], why: 'b' }, { s: 7, p: ['U1'], why: 'x' }] }), cands, 2);
    expect(out).toEqual([{ ids: ['uc-2'], why: 'b' }, null]);
    expect(judge.parseJudgeReply('not json', cands, 2)).toBeNull();
  });
  it('the message shows the person\'s words, not Cowork\'s system text', () => {
    const msg = judge.buildJudgeMessage('Finance', [{ id: 'x', title: 'T', description: 'D', keywords: [] }], [{ surface: 'cowork', prompts: ['draft the commentary'], tools: ['salesforce'] }]);
    expect(msg).toContain('U1: T :: D');
    expect(msg).toContain('draft the commentary');
    expect(msg).toContain('tools: salesforce');
  });
});

describe('runUseCaseJudgeJob', () => {
  it('records the judged sessions as weekly matches; tools alone do not count', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await coworkSession('s-yes', 'anna', NOW - 3 * DAY, NOW - 3 * DAY + HOUR, ['<system-reminder>device</system-reminder> draft the variance commentary', 'tighten the wording']);
    await coworkSession('s-no', 'anna', NOW - 2 * DAY, NOW - 2 * DAY + HOUR, ['book a room for tuesday']);
    mockCreate.mockImplementationOnce(answerBy(t => (t.includes('variance') ? ['U1'] : [])));
    await setConfigValue('useCasesTrackerLastRun', '2099-01-01T00:00:00.000Z');

    const r = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r).toMatchObject({ considered: 2, judged: 2, matchedSessions: 1, failedBatches: 0 });
    // New matches ask the next cycle to refresh the adoption stage.
    const { getConfigValue } = await import('@/lib/config');
    expect(await getConfigValue('useCasesTrackerLastRun')).toBeFalsy();
    expect(await matchedSessions(uc.id)).toEqual(['s-yes']);
    const wk = await weekRow(uc.id, weekStart(NOW - 3 * DAY));
    expect(wk).toMatchObject({ session_count: 1, distinct_users: 1, matched_messages: 2 });

    const args = mockCreate.mock.calls[0][0];
    expect(args.thinking).toEqual({ type: 'disabled' });
    expect(args.output_config.format.type).toBe('json_schema');
    expect(args.model).toBe('claude-sonnet-5');
    expect(args.messages[0].content).not.toContain('system-reminder');
  });

  it('does not judge a session again unless it has new activity or its use cases changed', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await coworkSession('s1', 'anna', NOW - 3 * DAY, NOW - 3 * DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);

    // New activity, and this time it is not the work: the match goes, and the week is recounted.
    await sql.run(`UPDATE cowork_session_stats SET last_event_at = ? WHERE session_id = 's1'`, [NOW - 2 * DAY]);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: [] }]));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual([]);
    expect(await weekRow(uc.id, weekStart(NOW - 3 * DAY))).toMatchObject({ session_count: 0, distinct_users: 0 });

    // Rewording the use case changes the key, so the session is judged again.
    await updateUseCase(uc.id, { description: 'Finance writes the month-end variance commentary for the board pack.' });
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(1);
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
  });

  it('a session running the use case\'s own skill matches without asking, even with content off', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await sql.run(`INSERT INTO use_case_skill_drafts (use_case_id, skill_name, description, body_md, owner_questions_json, citations_json, corpus_stats_json, model, generated_at, downloaded_at)
      VALUES (?, 'variance-commentary', 'd', 'b', '[]', '{}', '{}', 'm', ?, ?)`, [uc.id, NOW, NOW]);
    await coworkSession('s-skill', 'anna', NOW - DAY, NOW - DAY + HOUR, ['/variance-commentary']);
    await sql.run(`INSERT INTO cowork_skill_invocations (id, user_id, session_id, skill_name, occurred_at) VALUES ('i1', 'anna', 's-skill', 'acme-library:variance-commentary', ?)`, [NOW - DAY]);
    await setConfigValue('useCasesSuggestUseContent', 'false');

    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate).not.toHaveBeenCalled();
    expect(await matchedSessions(uc.id)).toEqual(['s-skill']);
    const row = await sql.get<{ skill_matched_ids: string; model: string | null }>(`SELECT skill_matched_ids, model FROM use_case_session_judgements WHERE session_id = 's-skill'`);
    expect(JSON.parse(row!.skill_matched_ids)).toEqual([uc.id]);
    expect(row!.model).toBeNull();
  });

  it('sessions skipped while content was off are judged once it is on', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await coworkSession('s1', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    await setConfigValue('useCasesSuggestUseContent', 'false');
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate).not.toHaveBeenCalled();

    await setConfigValue('useCasesSuggestUseContent', 'true');
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).judged).toBe(1);
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
  });

  it('judges Code sessions too, and only finished ones', async () => {
    await user('dev', 'Finance');
    const uc = await financeUseCase();
    await codeSession('c-done', 'dev', NOW - DAY, NOW - DAY + HOUR, ['write the variance commentary generator']);
    await codeSession('c-live', 'dev', NOW - 10 * 60, NOW - 5 * 60, ['still working']);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    const r = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r.considered).toBe(1);
    expect(await matchedSessions(uc.id)).toEqual(['c-done']);
    expect(mockCreate.mock.calls[0][0].messages[0].content).toContain('(code, 1 prompts)');
  });

  it('judges a session only against its department\'s use cases and those with no department', async () => {
    await user('anna', 'Finance');
    await user('sam', 'Sales');
    const fin = await financeUseCase();
    const all = await createUseCase({ title: 'Meeting notes', description: 'Anyone writes up meeting notes.', departments: [], status: 'confirmed' } as never);
    await coworkSession('s-sales', 'sam', NOW - DAY, NOW - DAY + HOUR, ['write up the client meeting notes']);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    const msg = mockCreate.mock.calls[0][0].messages[0].content as string;
    expect(msg).toContain('Meeting notes');
    expect(msg).not.toContain('Month-end variance commentary');
    expect(await matchedSessions(all.id)).toEqual(['s-sales']);
    expect(await matchedSessions(fin.id)).toEqual([]);
  });

  it('an API error stops the run and records nothing for the sessions not reached; a cut-off batch is retried', async () => {
    await user('anna', 'Finance');
    await financeUseCase();
    await coworkSession('s1', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockRejectedValueOnce(new Error('overloaded'));
    const r1 = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r1.apiError).toBe('overloaded');
    expect(await sql.get(`SELECT count(*)::int AS n FROM use_case_session_judgements`)).toEqual({ n: 0 });

    mockCreate.mockResolvedValueOnce(reply([], 'max_tokens'));
    const r2 = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r2.failedBatches).toBe(1);
    expect(await sql.get(`SELECT count(*)::int AS n FROM use_case_session_judgements`)).toEqual({ n: 0 });
  });

  it('an archived use case is not judged against but keeps its history, and un-archiving goes on from there', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await coworkSession('s1', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    await updateUseCase(uc.id, { status: 'archived' });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
    const wk = weekStart(NOW - DAY);
    expect(await weekRow(uc.id, wk)).toMatchObject({ session_count: 1, distinct_users: 1 });

    // Work done while it is archived is judged against the other use cases only, and changes nothing here.
    const other = await createUseCase({ title: 'Invoice chasing', description: 'Finance chases late invoices.', departments: ['Finance'], status: 'confirmed' } as never);
    await coworkSession('s2', 'anna', NOW - DAY, NOW - DAY + 2 * HOUR, ['draft the variance commentary again']);
    mockCreate.mockImplementation(answerBy(() => []));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate.mock.calls.at(-1)![0].messages[0].content).not.toContain('Month-end variance commentary');
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
    expect(await matchedSessions(other.id)).toEqual([]);

    // Un-archived with nobody to read the sessions: what was matched is still matched.
    await setConfigValue('useCasesSuggestUseContent', 'false');
    await updateUseCase(uc.id, { status: 'confirmed' });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s1']);

    // Read again: the session done meanwhile joins it.
    await setConfigValue('useCasesSuggestUseContent', 'true');
    mockCreate.mockImplementation(answerBy(t => (t.includes('variance') ? ['U1', 'U2'] : [])));
    await updateUseCase(uc.id, { description: 'Finance drafts the variance commentary for the board.' });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s1', 's2']);
  });

  it('one moved to another department while archived drops the old department\u2019s sessions when it comes back', async () => {
    await user('anna', 'Finance');
    await user('sam', 'Sales');
    const uc = await financeUseCase();
    await createUseCase({ title: 'Invoice chasing', description: 'Finance chases late invoices.', departments: ['Finance'], status: 'confirmed' } as never);
    await coworkSession('s1', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    await coworkSession('s2', 'sam', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      const n = /(U\d)[^\n]*Month-end variance/.exec(args.messages[0].content)?.[1];
      return answerBy(() => (n ? [n] : []))(args);
    });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
    await updateUseCase(uc.id, { status: 'archived' });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    await updateUseCase(uc.id, { departments: ['Sales'] });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    await updateUseCase(uc.id, { status: 'confirmed' });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s2']);
  });

  it('changing its departments or products never drops matches from sessions nobody can read again', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await coworkSession('s-gone', 'anna', NOW - 2 * DAY, NOW - 2 * DAY + HOUR, ['draft the variance commentary']);
    await coworkSession('s-kept', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockImplementation(answerBy(t => (t.includes('variance') ? ['U1'] : [])));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s-gone', 's-kept']);

    // Content analysis off: nothing can be read, so nothing is dropped.
    await setConfigValue('useCasesSuggestUseContent', 'false');
    await updateUseCase(uc.id, { departments: ['Legal'], surfaces: ['code'] });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s-gone', 's-kept']);

    // On again: the session whose words retention removed stays, the readable one follows the change.
    await setConfigValue('useCasesSuggestUseContent', 'true');
    await sql.run(`UPDATE cowork_messages SET content_full = NULL WHERE session_id = 's-gone'`);
    await updateUseCase(uc.id, { departments: ['HR'] });
    await createUseCase({ title: 'Invoice chasing', description: 'Finance chases late invoices.', departments: ['Finance'], status: 'confirmed' } as never);
    mockCreate.mockImplementation(answerBy(() => []));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s-gone']);
  });

  it("matches a use case's department whatever its capitals", async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase({ departments: ['finance '] });
    await coworkSession('s1', 'anna', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockResolvedValueOnce(reply([{ s: 1, p: ['U1'] }]));
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['s1']);
  });
});

describe('ChatGPT and Codex', () => {
  async function chatgptConversation(id: string, userId: string, firstAt: number, lastAt: number, activeSecs: number, prompts: string[]) {
    await sql.run(`INSERT INTO chatgpt_session_time (session_id, user_id, source, first_at, last_at, active_secs, computed_at) VALUES (?, ?, 'chatgpt_chat', ?, ?, ?, ?)`,
      [id, userId, firstAt, lastAt, activeSecs, NOW]);
    for (const [i, p] of prompts.entries()) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
        VALUES (?, ?, ?, 'cowork_user_message', 'cowork', 'chatgpt_chat', ?, ?)`, [`${id}-m${i}`, id, userId, p, firstAt + i]);
    }
  }

  it('judges ChatGPT conversations as Work, and their time counts in the week', async () => {
    await user('anna', 'Finance');
    const uc = await financeUseCase();
    await chatgptConversation('chatgpt:c1', 'anna', NOW - 3 * DAY, NOW - 3 * DAY + HOUR, 1200, ['draft the variance commentary for the board']);
    mockCreate.mockImplementationOnce(answerBy(t => (t.includes('variance') ? ['U1'] : [])));

    const r = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r).toMatchObject({ considered: 1, judged: 1, matchedSessions: 1 });
    expect(await matchedSessions(uc.id)).toEqual(['chatgpt:c1']);
    const wk = await sql.get<{ session_count: number; measured_duration_secs: number | null }>(
      `SELECT session_count, measured_duration_secs FROM use_case_activation_weeks WHERE use_case_id = ? AND week_start = ?`, [uc.id, weekStart(NOW - 3 * DAY)]);
    expect(wk).toMatchObject({ session_count: 1, measured_duration_secs: 1200 });
  });

  it("a Code-only use case takes Codex sessions, and Codex's failed actions count as errors", async () => {
    await user('ben', 'Engineering');
    const uc = await createUseCase({ title: 'Release notes', description: 'Engineering writes the release notes each sprint.',
      departments: ['Engineering'], surfaces: ['code'], keywords: ['release notes'], status: 'confirmed' } as never);
    await codeSession('codex:x1', 'ben', NOW - 2 * DAY, NOW - 2 * DAY + HOUR, ['write the release notes for this sprint']);
    await sql.run(`INSERT INTO codex_actions (id, user_id, session_id, tool_name, failed, occurred_at) VALUES ('a1', 'ben', 'codex:x1', 'shell', 1, ?), ('a2', 'ben', 'codex:x1', 'shell', 0, ?)`, [NOW - 2 * DAY, NOW - 2 * DAY]);
    mockCreate.mockImplementationOnce(answerBy(t => (t.includes('release notes') ? ['U1'] : [])));

    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await matchedSessions(uc.id)).toEqual(['codex:x1']);
    const wk = await sql.get<{ tool_error_count: number | null }>(
      `SELECT tool_error_count FROM use_case_activation_weeks WHERE use_case_id = ? AND week_start = ?`, [uc.id, weekStart(NOW - 2 * DAY)]);
    expect(wk?.tool_error_count).toBe(1);
  });
});

describe('a large backlog', () => {
  it('judges 500 sessions in one run, newest first and once each, and says when time ran out', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id) SELECT 'b' || n, 'b' || n, 'fin' FROM generate_series(1, 500) n`);
    await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, first_event_at, last_event_at, computed_at) SELECT 'b' || n, 'fin', ? - n * 60, ? - n * 60, ? FROM generate_series(1, 500) n`, [NOW - 2 * DAY, NOW - 2 * DAY + 30, NOW]);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at)
      SELECT 'b' || n || '-m', 'b' || n, 'fin', 'cowork_user_message', 'cowork', 'draft the variance commentary', ? - n * 60 FROM generate_series(1, 500) n`, [NOW - 2 * DAY]);
    let calls = 0, inFlight = 0, most = 0;
    mockCreate.mockImplementation(async args => {
      calls++;
      most = Math.max(most, ++inFlight);
      await new Promise(r => setTimeout(r, 3));
      inFlight--;
      return answerBy(() => [])(args);
    });
    const part = await judge.runUseCaseJudgeJob({ nowS: NOW, mayContinue: () => calls < 20 });
    expect(part.more).toBe(true);
    const newestLeft = await sql.get<{ n: number }>(`SELECT MIN(SUBSTRING(s.session_id FROM 2)::int) AS n FROM cowork_session_stats s LEFT JOIN use_case_session_judgements j ON j.session_id = s.session_id WHERE j.session_id IS NULL`);
    expect(newestLeft!.n).toBe(part.judged + 1);
    const rest = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(rest).toMatchObject({ more: false, failedBatches: 0 });
    expect(part.judged + rest.judged).toBe(500);
    expect(most).toBeGreaterThan(2);
    expect(most).toBeLessThanOrEqual(6);
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);
  });

  it('does not start again straight away when Claude could read little of the work', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    for (let i = 0; i < 60; i++) await coworkSession(`u${i}`, 'fin', NOW - DAY - i * 60, NOW - DAY - i * 60 + 30, ['draft it']);
    let calls = 0;
    mockCreate.mockImplementation(async () => { calls++; return { content: [{ type: 'text', text: '{"res' }], stop_reason: 'max_tokens' }; });
    expect(await judge.runUseCaseJudgeJob({ nowS: NOW, mayContinue: () => calls < 3 })).toMatchObject({ judged: 0, more: false });
  });

  it('says there is more when time runs out inside the last group', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    for (let i = 0; i < 150; i++) await coworkSession(`v${i}`, 'fin', NOW - DAY - i * 60, NOW - DAY - i * 60 + 30, ['draft it']);
    let calls = 0;
    mockCreate.mockImplementation(async args => { calls++; return answerBy(() => ['U1'])(args); });
    const r = await judge.runUseCaseJudgeJob({ nowS: NOW, mayContinue: () => calls < 3 });
    expect(r.judged).toBeGreaterThan(0);
    expect(r.more).toBe(true);
  });

  it('with no Claude key, records each session once and judges it when a key is added', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    await coworkSession('k', 'fin', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    await setConfigValue('anthropicAiApiKey', '');
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(1);
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);
    await setConfigValue('anthropicAiApiKey', 'sk-test');
    mockCreate.mockImplementation(answerBy(() => ['U1']));
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).judged).toBe(1);
  });

  it('stores nothing about someone erased while Claude was reading', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    await coworkSession('gone', 'fin', NOW - DAY, NOW - DAY + HOUR, ['draft it']);
    mockCreate.mockImplementation(async args => { await sql.run(`DELETE FROM cowork_session_stats WHERE session_id = 'gone'`); return answerBy(() => ['U1'])(args); });
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await sql.get(`SELECT 1 FROM use_case_session_judgements WHERE session_id = 'gone'`)).toBeUndefined();
  });

  it('a session it cannot read is tried once a run, not over and over', async () => {
    await user('fin', 'Finance');
    await financeUseCase();
    await coworkSession('bad', 'fin', NOW - DAY, NOW - DAY + HOUR, ['draft it']);
    mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'not json' }], stop_reason: 'end_turn' });
    expect(await judge.runUseCaseJudgeJob({ nowS: NOW })).toMatchObject({ considered: 1, judged: 0, failedBatches: 1, more: false });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });

  it('a person with two linked accounts in different departments is judged once and then left alone', async () => {
    await user('two', null);
    for (const [id, dept] of [['a1', 'Finance'], ['a2', 'Sales']]) {
      await sql.run(`INSERT INTO admin_users (id, email, display_name, password_hash, role, department, linked_cowork_user_id) VALUES (?, ?, ?, 'x', 'pulse', ?, 'two')`, [id, `${id}@t.local`, id, dept]);
    }
    await financeUseCase();
    await coworkSession('s', 'two', NOW - DAY, NOW - DAY + HOUR, ['draft the variance commentary']);
    mockCreate.mockImplementation(answerBy(() => ['U1']));
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).judged).toBe(1);
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);
  });
});
