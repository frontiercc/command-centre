// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The daily AI check's request has a ceiling: at 10,000 people, with every part of it as full as it
// can be, it stays well under 100,000 tokens. And the summary of the daily figures keeps what matters.
import { describe, it, expect } from 'vitest';
import { formatDataForAnalysis, summariseSnapshots, SNAPSHOT_MAX_PEOPLE } from '@/lib/anthropic/ai/anomaly-data';
import { OPENAI_ACTIVITY_MAX_PEOPLE, type OpenAiPersonActivity } from '@/lib/openai/activity-by-person';
import type { AnalyticsSnapshot, ComplianceEvent, OtelEvent } from '@/lib/db/queries';

const id = (i: number) => i.toString(16).padStart(64, 'a');
const snapshot = (user: string, date: string, messages: number) => ({
  id: `${user}-${date}`, user_id: user, snapshot_date: date, conversations: 3, messages_sent: messages, code_commits: 1, code_prs: 0, surface_chat: 1, surface_code: 1,
}) as unknown as AnalyticsSnapshot;
const DAYS = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];

describe('the daily check\'s request', () => {
  it('stays bounded at 10,000 people', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => DAYS.map((d, j) => snapshot(id(i), d, 1000 + ((i * 7 + j * 13) % 900)))).flat();
    const long = 'x'.repeat(5000);
    const at = 1_798_000_000;
    const full = <T>(n: number, row: (i: number) => object) => Array.from({ length: n }, (_, i) => row(i)) as unknown as T[];
    const text = formatDataForAnalysis(
      full<ComplianceEvent>(100, i => ({ id: id(i), user_id: id(i), event_type: 'x'.repeat(60), surface: 'cowork', flagged: 1, occurred_at: at })),
      full<OtelEvent>(100, i => ({ id: id(i), user_id: id(i), session_id: id(i), tool_name: long, file_paths: JSON.stringify(Array(500).fill(long)), duration_ms: 99999, occurred_at: at })),
      summariseSnapshots(rows),
      full(100, i => ({ user_id: id(i), surface: 'cowork', product: 'Claude Cowork', message_type: 'cowork_user_message', flagged: 1, flag_reason: long, occurred_at: at })),
      full(50, i => ({ user_id: id(i), flagged: 1, flag_reason: long, occurred_at: at })),
      full<OpenAiPersonActivity>(OPENAI_ACTIVITY_MAX_PEOPLE, i => Object.fromEntries([
        ['user_id', id(i)], ['last_at', at], ...['codex_turns_24h', 'codex_turns_7d', 'codex_days_before', 'codex_input_tokens_24h', 'codex_input_tokens_7d', 'codex_cached_input_tokens_24h',
          'codex_cached_input_tokens_7d', 'codex_output_tokens_24h', 'codex_output_tokens_7d', 'chatgpt_chat_replies_24h', 'chatgpt_chat_replies_7d', 'chatgpt_work_replies_24h', 'chatgpt_work_replies_7d'].map(k => [k, 123456789]),
      ])),
    );
    // 159,000 characters when written: about 64,000 tokens at the two and a half characters a token ids and numbers run at.
    expect(text.length).toBeLessThan(165_000);
  });

  it('gives the totals by day and the people furthest from their own usual', () => {
    const rows = [
      ...DAYS.map((d, i) => snapshot('spike', d, i === 6 ? 500 : 10)),
      ...DAYS.map((d, i) => snapshot('stopped', d, i === 6 ? 0 : 40)),
      ...DAYS.map(d => snapshot('steady', d, 20)),
      snapshot('new', DAYS[6], 300),
    ];
    const s = summariseSnapshots(rows)!;
    expect(s.latest).toBe('2026-12-27');
    expect(s.days.at(-1)).toMatchObject({ messages: 820 });
    expect(s.changed).toEqual([
      { user_id: 'spike', messages_latest_day: 500, messages_usual_day: 10, times_usual: 50 },
      { user_id: 'stopped', messages_latest_day: 0, messages_usual_day: 40, times_usual: 0 },
    ]);
    expect(SNAPSHOT_MAX_PEOPLE).toBe(100);
    expect(summariseSnapshots([])).toBeNull();
  });
});
