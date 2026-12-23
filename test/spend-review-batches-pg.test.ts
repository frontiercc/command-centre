// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Spend Review reads sessions a batch at a time (peers.ts, review-index.ts). However many batches
// they come in, everyone's figures and suggestions are the same as reading them all at once.
//
// HARNESS RULE: modules reaching getClient() are dynamic-imported after
// createTestDbClient() has bound DATABASE_URL.
import { describe, it, expect, vi } from 'vitest';

const batch = vi.hoisted(() => ({ size: undefined as number | undefined }));
vi.mock('@/lib/finance/spend-review/batches', async (original) => {
  const real = await original<typeof import('@/lib/finance/spend-review/batches')>();
  return { ...real, chunks: <T,>(arr: T[], size?: number) => real.chunks(arr, batch.size ?? size) };
});

const DAY = 86400;
const PERIOD = '2026-09';
const SEPT = Date.UTC(2026, 8, 1) / 1000;
const NOW = SEPT + 20 * DAY;
const PEOPLE = ['u-1', 'u-2', 'u-3', 'u-4', 'u-5'];
const CLAUDE = ['claude-opus-4-6', 'claude-sonnet-4-6'];
const OPENAI = ['gpt-6-pro', 'gpt-6.1-terra'];

describe('spend review in batches (postgres)', () => {
  it('gives the same index in batches of two as in one go', async () => {
    const { createTestDbClient } = await import('./helpers/db');
    const { client, cleanup } = await createTestDbClient('postgres');
    try {
      const { schema } = await import('@/lib/db/schema');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = client as any;
      await db.insert(schema.users).values(PEOPLE.map(id => ({ id, email: `${id}@test.local`, display_name: id, department: 'Sales' })));

      const cowork: object[] = []; const messages: object[] = []; const labels: object[] = []; const coworkStats: object[] = [];
      const skills: object[] = []; const calls: object[] = []; const codeStats: object[] = []; const codeLabels: object[] = [];
      const replies: object[] = []; const costs: object[] = []; const turns: object[] = [];
      PEOPLE.forEach((user_id, p) => {
        for (let i = 0; i < 4; i++) {
          // Half this month, half last month: colleagues' sessions reach back further than the month.
          const at = SEPT + (i % 2 ? 2 + i : -8 - i) * DAY + p * 3600;
          const label = { user_id, tier: 1 + ((p + i) % 3), task_type: i < 3 ? 'analysis' : 'synthesis', classifier_confidence: 0.9, classifier_model: 'test', classified_at: at };
          const cw = `cw-${p}-${i}`;
          cowork.push({ id: cw, conversation_id: cw, user_id, started_at: at });
          messages.push(
            { id: `${cw}-p`, session_id: cw, user_id, message_type: 'cowork_user_message', content_full: p === 0 ? '<scheduled-task name="digest"> go' : 'prompt', occurred_at: at, surface: 'cowork' },
            { id: `${cw}-a`, session_id: cw, user_id, message_type: 'cowork_api_request', model: CLAUDE[(p + i) % 2], cost_usd: String(2 + p + i), token_usage: { inputTokens: 1_000_000 * (p + 1), outputTokens: 50_000, cacheReadTokens: 0, cacheCreationTokens: 0 }, occurred_at: at + 60, surface: 'cowork' },
          );
          labels.push({ ...label, cowork_message_id: `${cw}-p` });
          coworkStats.push({ session_id: cw, user_id, first_event_at: at, last_event_at: at + 600, active_secs: 600, tool_call_count: 1, produced_output: (p + i) % 2, computed_at: at });
          if (p > 0) skills.push({ id: `${cw}-s`, user_id, session_id: cw, skill_name: 'deck-builder', occurred_at: at + 30 });

          const cc = `cc-${p}-${i}`; const cx = `codex:${p}-${i}`;
          calls.push({ id: `${cc}-a`, user_id, session_id: cc, model: CLAUDE[i % 2], input_tokens: 500_000 * (i + 1), output_tokens: 20_000, occurred_at: at });
          turns.push({ id: `${cx}-t`, user_id, session_id: cx, model: OPENAI[i % 2], started_at: at, uncached_input_tokens: 10_000, cached_input_tokens: 0, output_tokens: 100_000 * (p + 1) });
          for (const session_id of [cc, cx]) {
            codeStats.push({ session_id, user_id, first_at: at, last_at: at + 600, active_secs: 600, user_msg_count: 2, tool_use_count: 3, commit_count: 1, computed_at: at });
            codeLabels.push({ session_id, user_id, work_type: 'feature', tier: 1 + ((p + i) % 3), confidence: 0.9, classifier_model: 'test', status: 'classified', classified_at: at });
          }

          // Two conversations share one hour's cost, so a person's replies must be read together.
          for (const half of ['a', 'b']) {
            const gp = `chatgpt:${p}-${i}-${half}`;
            messages.push({ id: `${gp}-p`, session_id: gp, user_id, message_type: 'cowork_user_message', content_full: 'prompt', occurred_at: at, surface: 'cowork', source: 'chatgpt_chat' });
            labels.push({ ...label, cowork_message_id: `${gp}-p` });
            replies.push({ id: `${gp}-r`, user_id, session_id: gp, source: half === 'a' ? 'chatgpt_chat' : 'chatgpt_work', model: OPENAI[0], occurred_at: at + 60 });
          }
          costs.push({ id: `oc-${p}-${i}`, user_id, hour_start: at, product: 'chatgpt', model: OPENAI[0], input_tokens: 200_000 * (p + 1), cached_input_tokens: 0, output_tokens: 0, cost_usd: '0', billed_in: 'usd' });
        }
      });
      await db.insert(schema.coworkSessions).values(cowork);
      await db.insert(schema.coworkMessages).values(messages);
      await db.insert(schema.pulseClassifications).values(labels);
      await db.insert(schema.coworkSessionStats).values(coworkStats);
      await db.insert(schema.coworkSkillInvocations).values(skills);
      await db.insert(schema.codeAssistantMeta).values(calls);
      await db.insert(schema.codexTurns).values(turns);
      await db.insert(schema.codeSessionStats).values(codeStats);
      await db.insert(schema.codeSessionClassifications).values(codeLabels);
      await db.insert(schema.openaiReplies).values(replies);
      await db.insert(schema.openaiCosts).values(costs);

      const { buildSpendReviewIndex, buildSpendReview } = await import('@/lib/finance/spend-review');
      const both = async () => ({ index: await buildSpendReviewIndex(PERIOD, NOW), review: await buildSpendReview('u-1', PERIOD, NOW) });
      const whole = await both();
      batch.size = 2;
      const batched = await both();

      // Something to compare: every product, colleagues' tools, and the scheduled task.
      expect(new Set(whole.review.work.map(w => w.surface))).toEqual(new Set(['code', 'codex', 'cowork', 'chatgpt']));
      expect(whole.review.work.find(w => w.key === 'cowork:analysis')!.peer).toMatchObject({ users: 4, sessions: 12 });
      expect(whole.review.work.find(w => w.key === 'chatgpt:analysis')!.peer).toMatchObject({ users: 4, sessions: 24 });
      expect(whole.review.work.flatMap(w => w.routes).some(r => r.kind === 'tool' && r.name === 'deck-builder')).toBe(true);
      expect(whole.review.scheduledTasks.map(t => [t.name, t.runs])).toEqual([['digest', 2]]);
      expect(whole.index.people).toHaveLength(PEOPLE.length);

      const rounded = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => typeof x === 'number' ? Number(x.toFixed(9)) : x));
      expect(rounded(batched)).toEqual(rounded(whole));

      // A conversation two people replied in, who would land in different groups: still one
      // conversation, with both people's cost.
      const at = SEPT + 15 * DAY;
      const pair = [PEOPLE[0], PEOPLE[4]];
      await db.insert(schema.openaiReplies).values(pair.map(user_id => ({ id: `both-${user_id}`, user_id, session_id: 'chatgpt:both', source: 'chatgpt_chat', model: OPENAI[0], occurred_at: at + 60 })));
      await db.insert(schema.openaiCosts).values(pair.map(user_id => ({ id: `both-${user_id}`, user_id, hour_start: at, product: 'chatgpt', model: OPENAI[0], input_tokens: 100_000, cached_input_tokens: 0, output_tokens: 0, cost_usd: '0', billed_in: 'usd' })));
      const { chatgptSpendInGroups } = await import('@/lib/finance/spend-review/session-spend');
      const { DEFAULT_RATES } = await import('@/lib/pulse/code/rates');
      const seen: Array<{ sessionId: string; spend: number }> = [];
      for await (const group of chatgptSpendInGroups(client, DEFAULT_RATES, SEPT, NOW)) seen.push(...group);
      expect(new Set(seen.map(s => s.sessionId)).size).toBe(seen.length);
      expect(seen.find(s => s.sessionId === 'chatgpt:both')!.spend).toBeCloseTo(2, 6);
    } finally { batch.size = undefined; await cleanup(); }
  }, 60_000);
});
