// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The anomaly check's Codex token rule: the last 24 hours against the days they used Codex in the six before.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { codexTokensTimesUsual, formatDataForAnalysis } from '@/lib/anthropic/ai/anomaly-data';
import type { OpenAiPersonActivity } from '@/lib/openai/activity-by-person';

const person = (in24: number, in7: number, out24 = 0, out7 = 0, days = 6) => ({
  user_id: 'u1', codex_days_before: days, codex_input_tokens_24h: in24, codex_input_tokens_7d: in7, codex_output_tokens_24h: out24, codex_output_tokens_7d: out7, last_at: 1_790_000_000,
}) as OpenAiPersonActivity;

describe('codexTokensTimesUsual', () => {
  it('is 1 for the same use every day', () => expect(codexTokensTimesUsual(person(100, 700))).toBe(1));
  it('is 1 for the same use on only some days', () => {
    expect(codexTokensTimesUsual(person(100, 300, 0, 0, 2))).toBe(1);
    expect(codexTokensTimesUsual(person(100, 200, 0, 0, 1))).toBe(1);
  });
  it('can pass 7, so a high setting still works', () => expect(codexTokensTimesUsual(person(2000, 2600))).toBe(20));
  it('counts tokens in and out', () => expect(codexTokensTimesUsual(person(300, 600, 300, 600))).toBe(6));
  it('is null with nothing in the six days before', () => {
    expect(codexTokensTimesUsual(person(5000, 5000))).toBeNull();
    expect(codexTokensTimesUsual(person(0, 0))).toBeNull();
  });
  it('is in the figures the check is sent', () => {
    const text = formatDataForAnalysis([], [], null, [], [], [person(2000, 2600)]);
    const t = JSON.parse(text.slice(text.indexOf('{'))) as { columns: string[]; rows: unknown[][] };
    expect(t.rows[0][t.columns.indexOf('codex_tokens_times_usual')]).toBe(20);
  });
  it('is what the Risk Scoring page describes', () => {
    expect(readFileSync('app/admin/risk/page.tsx', 'utf8')).toContain('reach this multiple of their average for the days they used Codex in the six days before');
  });
});
