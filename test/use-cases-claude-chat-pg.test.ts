// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Claude Chat in Use Cases, and matches that keep their product and working
// time after clean-up removes the session's own row. The Anthropic SDK is mocked.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

vi.mock('@anthropic-ai/sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(function () { return ({ messages: { create: mockCreate } }); }),
    __mockCreate: mockCreate,
  };
});

const HOUR = 3600;
const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);

let sql: TestSql;
let cleanup: () => Promise<void>;
let mockCreate: ReturnType<typeof vi.fn>;
let setConfigValue: typeof import('@/lib/config').setConfigValue;
let judge: typeof import('@/lib/usecases/session-judge');
let queries: typeof import('@/lib/usecases/queries');
let platform: typeof import('@/lib/usecases/platform-sessions');
let impact: typeof import('@/lib/usecases/impact');
let governance: typeof import('@/lib/usecases/governance');
let weekStart: typeof import('@/lib/pulse/period').weekStart;

/** The model says every session is the first use case it was given. */
const allMatch = async (args: { messages: Array<{ content: string }> }) => {
  const n = (args.messages[0].content.match(/\nSession \d+ \(/g) ?? []).length;
  return { content: [{ type: 'text', text: JSON.stringify({ results: Array.from({ length: n }, (_, i) => ({ s: i + 1, why: 'work', p: ['U1'] })) }) }], stop_reason: 'end_turn' };
};

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  ({ setConfigValue } = await import('@/lib/config'));
  judge = await import('@/lib/usecases/session-judge');
  queries = await import('@/lib/usecases/queries');
  platform = await import('@/lib/usecases/platform-sessions');
  impact = await import('@/lib/usecases/impact');
  governance = await import('@/lib/usecases/governance');
  ({ weekStart } = await import('@/lib/pulse/period'));
  const mod = await import('@anthropic-ai/sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  mockCreate = (mod as any).__mockCreate;
});
afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`DELETE FROM use_case_session_judgements; DELETE FROM use_case_week_matches; DELETE FROM use_case_activation_weeks;
    DELETE FROM use_case_suggestions; DELETE FROM use_case_skill_drafts; DELETE FROM use_cases; DELETE FROM code_session_classifications;
    DELETE FROM pulse_classifications; DELETE FROM chat_assistant_meta; DELETE FROM cowork_session_stats; DELETE FROM code_session_stats;
    DELETE FROM chatgpt_session_time; DELETE FROM cowork_messages; DELETE FROM cowork_sessions; DELETE FROM users;`);
  mockCreate.mockReset();
  mockCreate.mockImplementation(allMatch);
  await setConfigValue('useCasesEnabled', 'true');
  await setConfigValue('useCasesSuggestUseContent', 'true');
  await setConfigValue('anthropicAiApiKey', 'sk-test');
  await setConfigValue('useCaseJudgeChatRead', '');
  for (const [id, dept] of [['anna', 'Finance'], ['ben', 'Finance']]) {
    await sql.run(`INSERT INTO users (id, email, department) VALUES (?, ?, ?)`, [id, `${id}@t.local`, dept]);
  }
});

/** One Claude Chat conversation: a prompt, a reply five minutes later, a prompt five minutes after that. */
async function chat(id: string, userId: string, firstAt: number, prompts = ['draft the variance commentary', 'make it shorter'], reply = true) {
  await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at) VALUES (?, ?, ?, 'compliance', ?)`, [id, id, userId, firstAt]);
  for (const [i, p] of prompts.entries()) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, content_preview, occurred_at)
      VALUES (?, ?, ?, 'cowork_user_message', 'chat', 'compliance', ?, ?, ?)`, [`${id}-m${i}`, id, userId, p, p, firstAt + i * 600]);
  }
  if (reply) await sql.run(`INSERT INTO chat_assistant_meta (id, conversation_id, user_id, model, occurred_at) VALUES (?, ?, ?, 'claude-opus-5-5', ?)`, [`${id}-r`, id, userId, firstAt + 300]);
}
async function code(id: string, userId: string, firstAt: number, activeSecs: number | null) {
  await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, active_secs, computed_at) VALUES (?, ?, ?, ?, ?, ?)`, [id, userId, firstAt, firstAt + HOUR, activeSecs, NOW]);
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, content_preview, occurred_at)
    VALUES (?, ?, ?, 'code_user_message', 'code', 'write it', 'write it', ?)`, [`${id}-m`, id, userId, firstAt]);
}
async function useCase(surfaces: string[] = [], extra: Record<string, unknown> = {}) {
  return queries.createUseCase({ title: 'Variance commentary', description: 'Finance drafts the board variance commentary.', departments: ['Finance'], surfaces, status: 'confirmed', ...extra } as never);
}
const matched = async (ucId: string) => (await sql.all<{ session_id: string }>(
  `SELECT session_id FROM use_case_week_matches WHERE use_case_id = ? ORDER BY session_id`, [ucId])).map(r => r.session_id);

describe('Claude Chat conversations are judged', () => {
  it('a Chat-only use case matches them; one for Claude Cowork and Claude Code does not', async () => {
    const chatOnly = await useCase(['chat']);
    const others = await useCase(['cowork', 'code'], { title: 'Not chat' });
    const at = NOW - 10 * DAY;
    await chat('c1', 'anna', at);
    await chat('c-live', 'anna', NOW - 15 * 60);

    const r = await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(r).toMatchObject({ considered: 1, judged: 1, matchedSessions: 1 });
    expect(await matched(chatOnly.id)).toEqual(['c1']);
    expect(await matched(others.id)).toEqual([]);
    expect(mockCreate.mock.calls[0][0].messages[0].content).not.toContain('Not chat');
    expect(await sql.get(`SELECT surface, prompt_count FROM use_case_session_judgements WHERE session_id = 'c1'`)).toEqual({ surface: 'chat', prompt_count: 2 });
    // The time is measured as ChatGPT's is, from the gaps between prompts and replies.
    expect(await sql.get(`SELECT product, active_secs FROM use_case_week_matches WHERE session_id = 'c1'`)).toEqual({ product: 'chat', active_secs: 600 });
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);
  });

  it('with the content switch off no Chat prompt is sent', async () => {
    await useCase();
    await setConfigValue('useCasesSuggestUseContent', 'false');
    await chat('c1', 'anna', NOW - 10 * DAY);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('sends ten conversations a call', async () => {
    await useCase();
    for (let i = 0; i < 25; i++) await chat(`c${i}`, 'anna', NOW - 10 * DAY + i);
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).judged).toBe(25);
    expect(mockCreate).toHaveBeenCalledTimes(3);
  });

  it('a conversation resumed after clean-up removed its first prompt stays in the week it was first matched', async () => {
    const uc = await useCase();
    await chat('c1', 'anna', NOW - 20 * DAY);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    await sql.run(`DELETE FROM cowork_messages WHERE id = 'c1-m0'`);
    await sql.run(`UPDATE cowork_messages SET occurred_at = ? WHERE id = 'c1-m1'`, [NOW - 2 * DAY]);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await sql.all(`SELECT week_start FROM use_case_week_matches WHERE use_case_id = ?`, [uc.id])).toEqual([{ week_start: weekStart(NOW - 20 * DAY) }]);
  });

  it('counts under its own product on every page, and one event is not measured time', async () => {
    const uc = await useCase();
    await queries.updateUseCase(uc.id, { strategic: 1 });
    const at = NOW - 10 * DAY;
    await chat('c1', 'anna', at);
    await chat('c-one', 'ben', at, ['draft it'], false);
    await code('k1', 'ben', at, 1800);
    await judge.runUseCaseJudgeJob({ nowS: NOW });

    const sessions = (await platform.getUseCaseSessions(NOW, { openaiShown: true })).get(uc.id)!;
    expect(sessions.products).toEqual({ cowork: 0, code: 1, chat: 2, chatgpt: 0, codex: 0, unrecorded: 0 });
    expect(sessions.platforms).toEqual({ claude: 3, openai: 0 });
    const one = await impact.buildUseCaseImpact(uc.id, NOW);
    expect(one.participation.surfaces).toMatchObject({ chat: 2, code: 1, cowork: 0 });
    expect(one.participation.models.map(m => m.name)).toContain('claude-opus-5-5');
    expect(one.totals).toMatchObject({ durationSecs: 2400, chatDurationSecs: 600, codeDurationSecs: 1800, unrecordedDurationSecs: null });
    const bet = (await governance.buildGovernanceRollup(NOW, { minutesPerSession: 30, loadedCompAnnual: 90000 }, { openaiShown: true })).bets[0];
    expect(bet.measured.productSessions).toMatchObject({ chat: 2, code: 1 });
    expect(bet.measured.sessions).toBe(3);

    await sql.exec(`DELETE FROM use_case_week_matches WHERE session_id IN ('c1', 'k1')`);
    expect((await platform.getUseCaseHours(NOW, { openaiShown: true })).get(uc.id)!.products.chat).toBeNull();
  });
});

describe('Claude Chat prompts are read for suggestions', () => {
  it('with the everyday work, not the coding work', async () => {
    const { gatherDeptCorpora, gatherSessionFacts } = await import('@/lib/usecases/process-corpus');
    await chat('c1', 'anna', NOW - 3 * DAY);
    const [corpus] = await gatherDeptCorpora(NOW, 28, undefined, { surface: 'cowork', scaled: true });
    expect(corpus.excerpts.map(e => e.sessionId)).toEqual(['c1', 'c1']);
    expect(await gatherDeptCorpora(NOW, 28, undefined, { surface: 'code' })).toEqual([]);
    expect((await gatherSessionFacts(['c1'])).activeSecs).toBe(600);
  });

  it('names Claude Chat among the products a suggestion was found in', async () => {
    const store = await import('@/lib/usecases/suggestion-store');
    await chat('c1', 'anna', NOW - 3 * DAY);
    await store.upsertOpenSuggestion({
      signalKey: 'k', title: 'T', description: 'd', matchingRule: { skills: [], connectors: [], taskTypes: [], departments: ['Finance'] },
      evidence: { distinctUsers: 1, sessionCount: 1, departments: ['Finance'] }, nowS: NOW, department: 'Finance', surface: 'cowork', citedSessions: ['c1'],
    });
    expect((await store.listOpenSuggestions())[0].products).toEqual({ cowork: 0, code: 0, chat: 1, chatgpt: 0, codex: 0 });
    expect((await store.listOpenDeptBoxes())[0].groups[0].label).toContain('Claude Chat');
  });
});

describe('a match keeps its product and time', () => {
  it('after clean-up removes the session, the split still adds up to the headline', async () => {
    const uc = await useCase();
    await queries.updateUseCase(uc.id, { strategic: 1 });
    const at = NOW - 40 * DAY;
    await chat('c1', 'anna', at);
    await code('k1', 'ben', at, 100);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
      VALUES ('g-m', 'chatgpt:g1', 'ben', 'cowork_user_message', 'cowork', 'chatgpt_chat', 'draft it', ?)`, [at]);
    await sql.run(`INSERT INTO chatgpt_session_time (session_id, user_id, source, first_at, last_at, active_secs, computed_at) VALUES ('chatgpt:g1', 'ben', 'chatgpt_chat', ?, ?, 900, ?)`, [at, at + 900, NOW]);
    await judge.runUseCaseJudgeJob({ nowS: NOW });

    for (const mode of ['strip', 'purge']) {
      await setConfigValue('retentionMode', mode);
      for (const k of ['retentionChatDays', 'retentionCoworkDays', 'retentionCodeDays'] as const) await setConfigValue(k, '30');
      const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
      await runRetentionCleanup();
      // Counting the week again must not lose what was measured.
      const { recomputeWeekImpact } = await import('@/lib/usecases/impact-rollup');
      await recomputeWeekImpact(uc.id, weekStart(at));

      const t = (await impact.buildUseCaseImpact(uc.id, NOW)).totals;
      expect(t).toMatchObject({ durationSecs: 1600, chatDurationSecs: 600, codeDurationSecs: 100, chatgptDurationSecs: 900 });
      const m = (await governance.buildGovernanceRollup(NOW, { minutesPerSession: 30, loadedCompAnnual: 90000 }, { openaiShown: true })).bets[0].measured;
      expect(m.productSessions).toEqual({ cowork: 0, code: 1, chat: 1, chatgpt: 1, codex: 0, unrecorded: 0 });
      expect(m.sessions).toBe(3);
    }
    expect(await sql.all(`SELECT session_id FROM code_session_stats UNION SELECT session_id FROM chatgpt_session_time`)).toEqual([]);
  });

  it('time whose session is already gone is named, so the parts add up', async () => {
    const uc = await useCase();
    const wk = weekStart(NOW - 14 * DAY);
    await sql.run(`INSERT INTO use_case_activation_weeks (use_case_id, week_start, distinct_users, session_count, measured_duration_secs, updated_at) VALUES (?, ?, 1, 2, 9000, 1)`, [uc.id, wk]);
    await code('k1', 'ben', NOW - 14 * DAY, 1800);
    await sql.run(`INSERT INTO use_case_week_matches (use_case_id, week_start, user_id, session_id) VALUES (?, ?, 'ben', 'k1'), (?, ?, 'ben', 'gone')`, [uc.id, wk, uc.id, wk]);
    const { totals, participation } = await impact.buildUseCaseImpact(uc.id, NOW);
    expect(totals).toMatchObject({ durationSecs: 9000, codeDurationSecs: 1800, unrecordedDurationSecs: 7200 });
    expect(participation.surfaces).toMatchObject({ code: 1, unrecorded: 1 });
  });

  it('migration 0078 fills in what can still be told', async () => {
    const uc = await useCase();
    const wk = weekStart(NOW - 14 * DAY);
    await code('k1', 'ben', NOW - 14 * DAY, 1800);
    for (const id of ['k1', 'codex:x', 'chatgpt:x', 'judged', 'gone']) {
      await sql.run(`INSERT INTO use_case_week_matches (use_case_id, week_start, user_id, session_id) VALUES (?, ?, 'ben', ?)`, [uc.id, wk, id]);
    }
    await sql.run(`INSERT INTO use_case_session_judgements (session_id, surface, user_id, candidate_key, first_event_at, last_event_at, judged_at) VALUES ('judged', 'code', 'ben', 'k', 1, 1, 1)`);
    const file = readFileSync('lib/db/migrations-pg/0078_use_case_match_product.sql', 'utf8');
    await sql.exec(file.slice(file.indexOf('UPDATE')));
    // Safe to repeat, also once clean-up has removed the session.
    await sql.exec(`DELETE FROM code_session_stats`);
    await sql.exec(file.slice(file.indexOf('UPDATE')));
    expect(await sql.all(`SELECT session_id, product, active_secs FROM use_case_week_matches ORDER BY session_id`)).toEqual([
      { session_id: 'chatgpt:x', product: 'chatgpt', active_secs: null },
      { session_id: 'codex:x', product: 'codex', active_secs: null },
      { session_id: 'gone', product: null, active_secs: null },
      { session_id: 'judged', product: 'code', active_secs: null },
      { session_id: 'k1', product: 'code', active_secs: 1800 },
    ]);
  });
});

describe('clean-up, erasure and export cover Claude Chat judgements', () => {
  const judged = (id: string, surface: string, at: number) => sql.run(`INSERT INTO use_case_session_judgements (session_id, surface, user_id, reason, candidate_key, first_event_at, last_event_at, judged_at)
    VALUES (?, ?, 'anna', 'drafted commentary', 'k', ?, ?, ?)`, [id, surface, at, at, at]);

  it('goes on the Chat window in both modes', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    await setConfigValue('retentionChatDays', '30');
    await setConfigValue('retentionCoworkDays', '90');
    await setConfigValue('retentionCodeDays', '90');
    for (const mode of ['strip', 'purge']) {
      await setConfigValue('retentionMode', mode);
      await sql.exec(`DELETE FROM use_case_session_judgements`);
      await judged('chat-old', 'chat', NOW - 45 * DAY);
      await judged('chat-new', 'chat', NOW - 5 * DAY);
      await judged('cowork-same-age', 'cowork', NOW - 45 * DAY);
      await runRetentionCleanup();
      expect((await sql.all<{ session_id: string }>(`SELECT session_id FROM use_case_session_judgements ORDER BY 1`)).map(r => r.session_id)).toEqual(['chat-new', 'cowork-same-age']);
    }
  });

  it('is in the person\'s export and goes when they are erased', async () => {
    const { exportUserData, deleteUserData } = await import('@/lib/db/queries');
    const uc = await useCase();
    await chat('c1', 'anna', NOW - 10 * DAY);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    const data = await exportUserData('anna');
    expect(data!.use_cases.judged_sessions).toMatchObject([{ session_id: 'c1', surface: 'chat', reason: 'work' }]);
    expect(data!.use_cases.matched_sessions).toMatchObject([{ session_id: 'c1', use_case_id: uc.id, product: 'chat' }]);
    await deleteUserData('anna');
    expect(await sql.all(`SELECT session_id FROM use_case_session_judgements UNION SELECT session_id FROM use_case_week_matches`)).toEqual([]);
  });
});

describe('the products always add up to the total', () => {
  const total = async (id: string) => {
    const u = (await platform.getUseCaseSessions(NOW, { openaiShown: true })).get(id)!;
    const weeks = await sql.get<{ n: number }>(`SELECT SUM(session_count) AS n FROM use_case_activation_weeks WHERE use_case_id = ?`, [id]);
    return { parts: platform.sessionTotal(u.products), weekly: Number(weeks!.n), unrecorded: u.products.unrecorded };
  };

  it('after someone is erased, their sessions are not recorded rather than missing', async () => {
    const uc = await useCase();
    await chat('c1', 'anna', NOW - 10 * DAY);
    await chat('c2', 'ben', NOW - 10 * DAY);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    const { deleteUserData } = await import('@/lib/db/queries');
    await deleteUserData('anna');
    expect(await total(uc.id)).toEqual({ parts: 2, weekly: 2, unrecorded: 1 });
  });

  it('a chat resumed after a purge counts once, in its first week, with the later time added', async () => {
    const uc = await useCase();
    await chat('c1', 'anna', NOW - 40 * DAY); // 600 seconds
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    await sql.exec(`DELETE FROM cowork_messages; DELETE FROM chat_assistant_meta; DELETE FROM use_case_session_judgements;`);
    const later = NOW - 9 * DAY;
    for (const [i, at] of [later, later + 200].entries()) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
        VALUES (?, 'c1', 'anna', 'cowork_user_message', 'chat', 'compliance', 'more commentary', ?)`, [`c1-later${i}`, at]);
    }
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    const { recomputeWeekImpact } = await import('@/lib/usecases/impact-rollup');
    await recomputeWeekImpact(uc.id, weekStart(NOW - 40 * DAY)); // counting again adds nothing
    expect(await sql.all(`SELECT week_start, active_secs FROM use_case_week_matches`)).toEqual([{ week_start: weekStart(NOW - 40 * DAY), active_secs: 800 }]);
    expect(await total(uc.id)).toEqual({ parts: 1, weekly: 1, unrecorded: 0 });
  });

  it('with ChatGPT and Codex hidden, Governance leaves them out of every figure', async () => {
    const uc = await useCase();
    await queries.updateUseCase(uc.id, { strategic: 1 });
    const at = NOW - 14 * DAY;
    await chat('c1', 'anna', at);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
      VALUES ('g-m', 'chatgpt:g1', 'ben', 'cowork_user_message', 'cowork', 'chatgpt_chat', 'draft it', ?)`, [at]);
    await sql.run(`INSERT INTO chatgpt_session_time (session_id, user_id, source, first_at, last_at, active_secs, computed_at) VALUES ('chatgpt:g1', 'ben', 'chatgpt_chat', ?, ?, 900, ?)`, [at, at + 900, NOW]);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    const cal = { minutesPerSession: 30, loadedCompAnnual: 90000 };
    const all = (await governance.buildGovernanceRollup(NOW, cal, { openaiShown: true })).bets[0];
    const claude = (await governance.buildGovernanceRollup(NOW, cal, { openaiShown: false })).bets[0];
    const seconds = (h: number | null) => Math.round((h ?? 0) * 3600);
    expect([all.measured.sessions, all.measured.distinctUsers, seconds(all.measured.hours), all.estimated.hoursRecovered]).toEqual([2, 2, 1500, 1]);
    expect([claude.measured.sessions, claude.measured.distinctUsers, seconds(claude.measured.hours), claude.estimated.hoursRecovered]).toEqual([1, 1, 600, 0.5]);
    expect(claude.series.reduce((a: number, n) => a + (n ?? 0), 0)).toBe(1);

    // The use case page follows the same setting and shows the same figures.
    await setConfigValue('openaiShown', 'false');
    try {
      const page = await impact.buildUseCaseImpact(uc.id, NOW);
      expect(page.totals).toMatchObject({ sessions: 1, durationSecs: 600, estimateHours: 0.5, chatDurationSecs: 600, chatgptDurationSecs: null, unrecordedDurationSecs: null });
      expect(page.participation.surfaces).toMatchObject({ chat: 1, chatgpt: 0, unrecorded: 0 });
      expect(page.weeks.reduce((a, w) => a + (w.durationSecs ?? 0), 0)).toBe(600);
      const { activateUseCase } = await import('@/lib/usecases/match');
      expect(await activateUseCase(uc, NOW)).toMatchObject({ sessionCount: 1, distinctUsers: 1, matchedMessages: 2 });
      const { getMeasuredCompletedWeeks, withoutHidden } = await import('@/lib/usecases/weeks');
      const [w] = await withoutHidden(uc.id, await getMeasuredCompletedWeeks(uc.id, 1, at + 7 * DAY));
      expect(w).toMatchObject({ sessionCount: 1, distinctUsers: 1, matchedMessages: 2 });
    } finally {
      await setConfigValue('openaiShown', 'true');
    }
  });
});

describe('Claude Chat history', () => {
  const read = async () => (await sql.all<{ session_id: string }>(`SELECT session_id FROM use_case_session_judgements ORDER BY 1`)).map(r => r.session_id);
  const day = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

  it('is read a day at a time, newest first, after what ended in the last day, whenever it is imported', async () => {
    await useCase();
    await judge.runUseCaseJudgeJob({ nowS: NOW }); // the hub judged for a while before Claude Chat was connected
    await chat('new', 'anna', NOW - 12 * HOUR);
    await chat('old-1', 'anna', NOW - 8 * DAY);
    await chat('old-2', 'anna', NOW - 9 * DAY);
    await setConfigValue('useCaseJudgeChatRead', `${day(NOW)}:${judge.CHAT_BACKLOG_A_DAY - 1}`);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(await read()).toEqual(['new', 'old-1']);
    await chat('old-3', 'anna', NOW - 7 * DAY); // a later run of the same first sync
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).considered).toBe(0);
    await judge.runUseCaseJudgeJob({ nowS: NOW + DAY });
    expect(await read()).toEqual(['new', 'old-1', 'old-2', 'old-3']);
  });

  it('a reply that could not be read counts towards the day', async () => {
    await useCase();
    await chat('old-1', 'anna', NOW - 8 * DAY);
    await setConfigValue('useCaseJudgeChatRead', `${day(NOW)}:${judge.CHAT_BACKLOG_A_DAY - 1}`);
    mockCreate.mockImplementation(async () => ({ content: [{ type: 'text', text: 'no' }], stop_reason: 'max_tokens' }));
    expect((await judge.runUseCaseJudgeJob({ nowS: NOW })).failedBatches).toBe(1);
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});

describe('a busy hub', () => {
  it('loads a bounded number of prompts for suggestions, every week and day still represented', async () => {
    const { gatherDeptCorpora, MAX_PROMPTS_READ_PER_DEPT } = await import('@/lib/usecases/process-corpus');
    await sql.run(`INSERT INTO users (id, email, department) SELECT 'p' || g, 'p' || g || '@t.local', 'Finance' FROM generate_series(1, 300) g`);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
      SELECT 'b' || g, 'bs' || g, 'p' || (g % 300 + 1), 'cowork_user_message', 'chat', 'compliance', 'prompt number ' || g || repeat(' word', 2000),
             ? - (CASE WHEN g <= 5000 THEN g ELSE (g - 5000) * 4000 END) FROM generate_series(1, 5600) g`, [NOW]);
    const [c] = await gatherDeptCorpora(NOW, 28, undefined, { surface: 'cowork', scaled: true });
    expect(c.reads).toBe(6);
    expect(c.excerpts).toHaveLength(720);
    expect(new Set(c.excerpts.map(e => Math.floor(e.occurredAt / DAY))).size).toBeGreaterThanOrEqual(27);
    expect(MAX_PROMPTS_READ_PER_DEPT).toBeLessThan(5600);
  });
});

describe('typical depth', () => {
  it('is the commonest depth across the sessions, each at its deepest', async () => {
    const { activateUseCase } = await import('@/lib/usecases/match');
    const uc = await useCase();
    const at = NOW - 3 * DAY;
    for (const [id, tiers] of [['c1', [1, 2]], ['c2', [2, 1]], ['c3', [1, 3]]] as const) {
      await chat(id, 'anna', at);
      for (const [i, tier] of tiers.entries()) {
        await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classifier_status, classified_at)
          VALUES (?, 'anna', ?, 'analysis', 0.9, 'm', 'classified', ?)`, [`${id}-m${i}`, tier, NOW]);
      }
    }
    await judge.runUseCaseJudgeJob({ nowS: NOW });
    expect((await activateUseCase(uc, NOW)).typicalTier).toBe(2);
  });
});
