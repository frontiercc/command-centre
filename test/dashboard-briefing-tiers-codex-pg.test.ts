// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Dashboard summary: Codex's measured commits and spend are given to the
// model, and the sentence naming the largest tier is written from the figures.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';
import { tierSentence } from '@/lib/pulse/briefings/tier-sentence';
import { DEFAULT_TIER_NAMES as NAMES } from '@/lib/pulse/tier-names';

const calls = vi.hoisted(() => [] as Array<{ system: string; data: string }>);
vi.mock('@/lib/anthropic/credential', () => ({ getClaudeCredential: async () => 'k' }));
vi.mock('@/lib/anthropic/client', () => ({
  createAnthropicClient: () => ({ messages: { create: async (r: { system: string; messages: Array<{ content: string }> }) => {
    calls.push({ system: r.system, data: r.messages[0].content });
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ briefing: 'Codex made 1,234 commits. All is well.', risk_score: 10, risk_label: 'low', recommendations: [] }) }] };
  } } }),
}));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'viewer', userId: 'a1', email: 'a@x.test' }),
}));

describe('tierSentence', () => {
  it('names the largest tier, by the name the organisation gave it', () => {
    expect(tierSentence({ ...NAMES, t2: 'Joined-up' }, { tier1: 2, tier2: 5, tier3: 3 }, null))
      .toBe("Claude judged 50% of this week's prompts to be Joined-up work, the largest share.");
  });
  it('says when tiers are level, and names the product once there are two', () => {
    expect(tierSentence(NAMES, { tier1: 4, tier2: 4, tier3: 1 }, { tier1: 9, tier2: 0, tier3: 1 }))
      .toBe("Claude judged this week's prompts sent to Claude to be split evenly between Administrative and Meaningful work. Claude judged 90% of this week's prompts sent to ChatGPT to be Administrative work, the largest share.");
  });
  it('reads naturally when most of it is the lowest tier', () => {
    expect(tierSentence(NAMES, { tier1: 6, tier2: 3, tier3: 1 }, null)).toBe("Claude judged 60% of this week's prompts to be Administrative work, the largest share.");
    expect(tierSentence(NAMES, { tier1: 499, tier2: 1, tier3: 0 }, null)).toBe("Claude judged nearly all of this week's prompts to be Administrative work.");
    expect(tierSentence({ ...NAMES, t1: 'Routine work' }, { tier1: 3, tier2: 0, tier3: 0 }, null)).toBe("Claude judged all of this week's prompts to be Routine work.");
  });
  it('says nothing when nothing was judged', () => {
    expect(tierSentence(NAMES, { tier1: 0, tier2: 0, tier3: 0 }, null)).toBeNull();
    expect(tierSentence(NAMES, { tier1: 0, tier2: 0, tier3: 0 }, { tier1: 0, tier2: 0, tier3: 2 }))
      .toBe("Claude judged all of this week's prompts sent to ChatGPT to be Frontier work.");
  });
});

describe('the Dashboard summary', () => {
  let sql: TestSql, cleanup: () => Promise<void>;
  const now = Math.floor(Date.now() / 1000);
  const get = async () => (await (await import('@/app/api/ai/briefing/route')).GET(new NextRequest('http://localhost/api/ai/briefing?force=1'))).json();
  const codexRow = (spend: string | null, at: number) => sql.run(
    `INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, period_start, period_end, computed_at, granularity, session_count, commit_count, spend_usd)
     VALUES ('openai', 'organisation', 'org', ?, ?, ?, 'rolling_7d', 9, 1234, ?)`, [now - 7 * 86400, now, at, spend]);

  beforeAll(async () => {
    ({ sql, cleanup } = await (await import('./helpers/db')).createTestDatabase());
    await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@x.test')`);
    await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, period_start, period_end, computed_at, granularity, session_count, commit_count, spend_usd)
      VALUES ('organisation', 'org', ?, ?, ?, 'rolling_7d', 12, 55, 77.4)`, [now - 7 * 86400, now, now]);
    for (const [id, source, surface, tier] of [['c1', 'otel', 'cowork', 3], ['c2', 'otel', 'cowork', 3], ['c3', 'otel', 'cowork', 1], ['g1', 'chatgpt_chat', 'cowork', 1], ['x1', 'codex', 'code', 0]] as const) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, 'u1', ?, ?, ?, ?)`, [id, id, surface === 'code' ? 'code_user_message' : 'cowork_user_message', surface, source, now - 60]);
      if (tier) await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES (?, 'u1', ?, 'analysis', 0.9, 'test', ?)`, [id, tier, now]);
    }
    await codexRow('4567.8', now - 10);
  }, 180_000);
  afterAll(async () => { if (cleanup) await cleanup(); });

  it("gives Codex's own commits and spend, and adds the tier sentence after the model's text", async () => {
    const body = await get();
    const { system, data } = calls.at(-1)!;
    expect(JSON.parse(data.slice(data.indexOf('{'))).codePulse).toMatchObject({
      sevenDay: { spend: '$77', commit_count: '55' }, codexSevenDay: { spend: '$4,568', commit_count: '1,234' },
    });
    expect(system).not.toContain('not measured yet');
    expect(data).not.toContain('tierMixThisWeek');
    expect(body.briefing).toBe("Codex made 1,234 commits. All is well. Claude judged 67% of this week's prompts sent to Claude to be Frontier work, the largest share. Claude judged all of this week's prompts sent to ChatGPT to be Administrative work.");
  });

  it('says not priced, never $0, when Codex has no rate', async () => {
    await codexRow(null, now);
    await get();
    expect(calls.at(-1)!.data).toContain('"spend": "not priced"');
  });
});
