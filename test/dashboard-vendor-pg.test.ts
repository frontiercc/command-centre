// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The dashboard's Chat, Work and Code figures and its vendor switch: Claude
// Chat and ChatGPT Chat count as Chat, Claude Cowork and ChatGPT Work as Work,
// Claude Code and Codex as Code; each narrows to Claude or OpenAI. POSTGRES ONLY.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;

const NOW = Math.floor(Date.now() / 1000);
const HOUR = 3600;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;

  await sql.run(`INSERT INTO users (id, email, display_name, department, source, first_seen_at, last_seen_at) VALUES
    ('u-claude', 'ana@example.org', 'Ana', 'Finance', 'otel', 1, ?),
    ('u-openai', 'ben@example.org', 'Ben', 'Finance', 'openai', 1, ?),
    ('u-both', 'cy@example.org', 'Cy', 'Sales', 'otel', 1, ?)`, [NOW, NOW, NOW]);

  // [id, session, user, surface, source, flagged, hours ago]
  const rows: Array<[string, string, string, string, string, number, number]> = [
    ['m1', 'cc-1', 'u-claude', 'chat', 'compliance', 0, 2],         // Claude Chat
    ['m2', 'chatgpt:c1', 'u-openai', 'cowork', 'chatgpt_chat', 1, 3], // ChatGPT Chat
    ['m3', 'chatgpt:c2', 'u-openai', 'cowork', 'chatgpt_chat', 0, 4], // ChatGPT Chat
    ['m4', 'cw-1', 'u-claude', 'cowork', 'otel', 1, 5],              // Claude Cowork
    ['m5', 'chatgpt:w1', 'u-both', 'cowork', 'chatgpt_work', 0, 6],  // ChatGPT Work
    ['m6', 'code-1', 'u-both', 'code', 'otel', 0, 7],                // Claude Code
    ['m7', 'codex:s1', 'u-openai', 'code', 'codex', 1, 8],           // Codex
    ['m8', 'codex:s1', 'u-openai', 'code', 'codex', 0, 9],           // Codex
  ];
  for (const [id, session, user, surface, source, flagged, ago] of rows) {
    // A flagged prompt carries a personal-data reason, as the receivers write it.
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, flagged, flag_reason, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, session, user, surface === 'code' ? 'code_user_message' : 'cowork_user_message', surface, source, flagged,
        flagged ? 'PII detected: email' : null, NOW - ago * HOUR]);
  }
  // What Claude sends around a prompt (model calls, tool results) is stored as rows too, and a
  // session can hold nothing else: nobody typed a prompt in cw-quiet, so it is not a session here.
  for (const [id, session, type, surface] of [
    ['x1', 'cw-1', 'cowork_api_request', 'cowork'], ['x2', 'cw-1', 'cowork_tool_metadata', 'cowork'],
    ['x3', 'cw-quiet', 'cowork_api_request', 'cowork'], ['x4', 'cw-quiet', 'cowork_tool_metadata', 'cowork'],
  ]) {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, flagged, occurred_at)
      VALUES (?, ?, 'u-claude', ?, ?, 'otel', 0, ?)`, [id, session, type, surface, NOW - 5 * HOUR]);
  }
  await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, user_msg_count, computed_at) VALUES
    ('code-1', 'u-both', ?, ?, 1, ?), ('codex:s1', 'u-openai', ?, ?, 2, ?)`,
    [NOW - 7 * HOUR, NOW - 7 * HOUR, NOW, NOW - 9 * HOUR, NOW - 8 * HOUR, NOW]);
});
afterAll(async () => cleanup());

describe('dashboard figures by kind of work and vendor', () => {
  it('splits sessions a week into Chat, Work and Code, Claude and OpenAI, adding up', async () => {
    const { getSessionsPerWeekByProduct } = await import('@/lib/dashboard/queries');
    const s = await getSessionsPerWeekByProduct(NOW);
    expect(s.chat).toEqual({ total: 3, claude: 1, openai: 2 });
    expect(s.work).toEqual({ total: 2, claude: 1, openai: 1 });
    expect(s.code).toEqual({ total: 2, claude: 1, openai: 1 });
  });

  it('leaves out sessions nobody typed a prompt in, and keeps the script-started ones a part of the rest', async () => {
    const { getSessionsPerWeekByProduct, getAutomatedCodeRunsPerWeek, getSessionsThisWeekByProduct } = await import('@/lib/dashboard/queries');
    const { getCoworkSessionCountThisWeek } = await import('@/lib/db/queries');
    // Two script runs this week, one with a prompt and one without; the first Code session with
    // a prompt was four weeks ago, so the box averages over four weeks.
    await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, user_msg_count, computed_at) VALUES
      ('auto-1', 'u-both', ?, ?, 1, ?), ('auto-2', 'u-both', ?, ?, 0, ?), ('auto-3', 'u-both', ?, ?, 1, ?), ('auto-4', 'u-both', ?, ?, 1, ?),
      ('typed-old', 'u-both', ?, ?, 1, ?)`,
    [...Array(4).fill([NOW - 2 * HOUR, NOW - 2 * HOUR, NOW]).flat(), NOW - 27 * 86400, NOW - 27 * 86400, NOW]);
    await sql.run(`INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, classified_at)
      SELECT session_id, user_id, 'automated', 1, 1, 'rule:automated', 'classified', ? FROM code_session_stats WHERE session_id LIKE 'auto-%'`, [NOW]);
    try {
      // code-1, typed-old and three runs with a prompt over four weeks: 5 / 4.
      expect((await getSessionsPerWeekByProduct(NOW)).code.claude).toBe(1);
      expect((await getAutomatedCodeRunsPerWeek(NOW)).claude).toBe(1); // 3 / 4, over the box's own four weeks
      expect((await getSessionsThisWeekByProduct(NOW + 1)).code.claudeCode).toBe(4);
      expect(await getCoworkSessionCountThisWeek()).toBe(4); // cw-1 and the three ChatGPT conversations
    } finally {
      await sql.run(`DELETE FROM code_session_classifications WHERE session_id LIKE 'auto-%'`);
      await sql.run(`DELETE FROM code_session_stats WHERE session_id LIKE 'auto-%' OR session_id = 'typed-old'`);
    }
  });

  it('counts flagged prompts by kind and vendor', async () => {
    const { getFlaggedByProduct } = await import('@/lib/dashboard/queries');
    const f = await getFlaggedByProduct();
    expect(f.chat).toEqual({ total: 1, claude: 0, openai: 1 });
    expect(f.work).toEqual({ total: 1, claude: 1, openai: 0 });
    expect(f.code).toEqual({ total: 1, claude: 0, openai: 1 });
  });

  it('counts the week’s people by vendor', async () => {
    const { getActiveUsersByVendor, getActiveUsersForVendor } = await import('@/lib/dashboard/queries');
    expect(await getActiveUsersByVendor(NOW + 1)).toEqual({ claude: 2, openai: 2 });
    expect(await getActiveUsersForVendor('openai', NOW + 1)).toBe(2);
    expect(await getActiveUsersForVendor('claude', NOW + 1)).toBe(2);
  });

  it('ranks top people across the products shown, with each product counted', async () => {
    const { getTopUsersByProduct } = await import('@/lib/dashboard/queries');
    const { productsShown } = await import('@/lib/dashboard/vendor');
    const openai = await getTopUsersByProduct(5, productsShown('openai', true));
    expect(openai.map(u => [u.id, u.total_activity])).toEqual([['u-openai', 4], ['u-both', 1]]);
    expect(openai[0].products).toMatchObject({ chatgpt_chat: 2, codex: 2 });
    const all = await getTopUsersByProduct(5, productsShown('all', true));
    expect(all.find(u => u.id === 'u-both')).toMatchObject({ total_activity: 2, products: { chatgpt_work: 1, claude_code: 1 } });
    // Prompts only: the model calls and tool results around them are not Ana's messages.
    expect(all.find(u => u.id === 'u-claude')).toMatchObject({ total_activity: 2, products: { claude_chat: 1, claude_cowork: 1 } });
  });

  it('counts people per department for each product', async () => {
    const { getDepartmentBreakdownByProduct } = await import('@/lib/dashboard/queries');
    const finance = (await getDepartmentBreakdownByProduct()).find(d => d.department === 'Finance')!;
    expect(finance.products).toEqual({ claude_chat: 1, chatgpt_chat: 1, claude_cowork: 1, chatgpt_work: 0, claude_code: 0, codex: 1 });
  });

  it('keeps people the daily clean-up switched off in a department, and leaves out only those an admin deactivated', async () => {
    const { getDepartmentBreakdownByProduct } = await import('@/lib/dashboard/queries');
    const quiet = NOW - 45 * 86400;
    const { STALE_OTEL_AUTO_REASON } = await import('@/lib/jobs/user-cleanup');
    for (const [id, reason] of [['q-auto', STALE_OTEL_AUTO_REASON], ['q-admin', 'manual_admin'], ['q-old', null]] as const) {
      await sql.run(`INSERT INTO users (id, email, department, source, first_seen_at, last_seen_at, deactivated_at, deactivation_reason) VALUES (?, ?, 'Support', 'otel', 1, ?, ?, ?)`,
        [id, `${id}@example.org`, quiet, NOW, reason]);
    }
    const support = (await getDepartmentBreakdownByProduct()).find(d => d.department === 'Support')!;
    expect(support).toMatchObject({ user_count: 1, active_users: 0 });
    await sql.run(`DELETE FROM users WHERE id LIKE 'q-%'`);
  });

  it('measures stickiness for each product', async () => {
    const { getStickinessByProduct } = await import('@/lib/pulse/stickiness');
    const s = await getStickinessByProduct(NOW);
    expect(s.claude_chat.mau).toBe(1);
    expect(s.chatgpt_chat.mau).toBe(1);
    expect(s.chatgpt_work.mau).toBe(1);
    expect(s.codex.mau).toBe(1);
    expect(s.claude_code.mau).toBe(1);
  });

  it('measures stickiness for the chosen vendor, with ChatGPT Chat under Chat', async () => {
    const { getProductStickiness } = await import('@/lib/pulse/stickiness');
    const openai = await getProductStickiness(NOW, 'openai');
    expect(openai.chat.mau).toBe(1);
    expect(openai.cowork.mau).toBe(1); // ChatGPT Work
    expect(openai.code.mau).toBe(1);
    const all = await getProductStickiness(NOW);
    expect(all.chat.mau).toBe(2);
  });

  it('counts this week’s sessions for each product, for the briefing', async () => {
    const { getSessionsThisWeekByProduct } = await import('@/lib/dashboard/queries');
    expect(await getSessionsThisWeekByProduct(NOW + 1)).toEqual({
      chat: { claudeChat: 1, chatgptChat: 2 },
      work: { claudeCowork: 1, chatgptWork: 1 },
      code: { claudeCode: 1, codex: 1 },
    });
  });

  it('splits the week’s tier mix by vendor', async () => {
    const { getTierMixThisWeekByVendor } = await import('@/lib/dashboard/queries');
    await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES
      ('m1', 'u-claude', 2, 'analysis', 0.9, 'test', ?), ('m4', 'u-claude', 3, 'analysis', 0.9, 'test', ?),
      ('m2', 'u-openai', 1, 'drafting', 0.9, 'test', ?), ('m5', 'u-both', 2, 'analysis', 0.9, 'test', ?)`, [NOW, NOW, NOW, NOW]);
    expect(await getTierMixThisWeekByVendor(NOW + 1)).toEqual({
      claude: { tier1: 0, tier2: 1, tier3: 1 },
      openai: { tier1: 1, tier2: 1, tier3: 0 },
    });
  });

  it('gives the tier mix to the briefing as shares, null when nothing was classified', async () => {
    const { tierMixShares } = await import('@/lib/dashboard/queries');
    expect(tierMixShares({ tier1: 1, tier2: 2, tier3: 1 })).toEqual({ tier1: '25%', tier2: '50%', tier3: '25%' });
    expect(tierMixShares({ tier1: 0, tier2: 0, tier3: 0 })).toBeNull();
  });

  it('knows when OpenAI data exists', async () => {
    const { hasOpenAiData } = await import('@/lib/dashboard/queries');
    expect(await hasOpenAiData()).toBe(true);
  });
});
