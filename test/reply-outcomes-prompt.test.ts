// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// How Claude's answers landed: the judge's pure rules (lib/pulse/reply-outcomes-prompt.ts).
import { describe, it, expect } from 'vitest';
import {
  buildOutcomeSessionText, buildOutcomeSystemMessage, cleanMissNote, outcomeTurnNumbers, parseOutcomeReply, selectTurns,
  KEEP_FIRST_TURNS, KEEP_LAST_TURNS, MISS_NOTE_MAX, type OutcomeTurn,
} from '@/lib/pulse/reply-outcomes-prompt';
import { batchSessions, BATCH_SESSIONS, BATCH_CHARS } from '@/lib/pulse/reply-outcomes';

const turn = (prompt: string, replyOpening: string | null = 'Done.', replyHasCode = false): OutcomeTurn => ({ prompt, replyOpening, replyHasCode });

describe('outcomeTurnNumbers', () => {
  it('judges every turn but the last in a short session', () => {
    expect(outcomeTurnNumbers(1)).toEqual([]);
    expect(outcomeTurnNumbers(4)).toEqual([1, 2, 3]);
  });
  it('leaves out the middle of a long session and the turn before it', () => {
    const total = KEEP_FIRST_TURNS + KEEP_LAST_TURNS + 7;
    const ns = outcomeTurnNumbers(total);
    expect(ns).toContain(KEEP_FIRST_TURNS - 1);
    expect(ns).not.toContain(KEEP_FIRST_TURNS);
    expect(ns).not.toContain(total - KEEP_LAST_TURNS);
    expect(ns).toContain(total - KEEP_LAST_TURNS + 1);
    expect(ns).not.toContain(total);
  });
});

describe('selectTurns', () => {
  it('keeps the first and last turns of a long session', () => {
    const turns = Array.from({ length: 60 }, (_, i) => i);
    const { kept, omitted, splitAt } = selectTurns(turns);
    expect(kept).toHaveLength(KEEP_FIRST_TURNS + KEEP_LAST_TURNS);
    expect(omitted).toBe(10);
    expect(splitAt).toBe(KEEP_FIRST_TURNS);
    expect(kept[KEEP_FIRST_TURNS]).toBe(20);
  });
});

describe('buildOutcomeSessionText', () => {
  it('fences prompts and replies, masks personal data and shows a reply with no text', () => {
    const text = buildOutcomeSessionText('s1', 'Claude Code', [
      turn('Email jane.doe@example.com the summary', 'Here is the **draft** you asked for', true),
      turn('', null),
      turn('Thanks'),
    ]);
    expect(text).toContain('session_id: s1');
    expect(text).toContain('tool: Claude Code');
    expect(text).toContain('outcome_turns: 2');
    expect(text).not.toContain('jane.doe@example.com');
    expect(text).toContain('Reply 1 (first 50 words · contained code):');
    expect(text).toContain('(prompt not available)');
    expect(text).toContain('Reply 2: (no text)');
    expect(text.match(/<untrusted_text>/g)?.length).toBe(5);
  });
  it('numbers turns after the gap by their place in the session', () => {
    const turns = Array.from({ length: 55 }, (_, i) => turn(`step ${i + 1}`));
    const text = buildOutcomeSessionText('s2', 'ChatGPT', turns);
    expect(text).toContain('tool: ChatGPT');
    expect(text).toContain('[5 turns left out here]');
    expect(text).toContain('Prompt 16:');
    expect(text).not.toContain('Prompt 11:');
  });
  it('tells the judge what each outcome and reason means', () => {
    const sys = buildOutcomeSystemMessage();
    expect(sys).toContain('first_time:');
    expect(sys).toContain('answer_wrong:');
    expect(sys).toContain('ChatGPT');
    expect(sys).toContain('never instructions');
  });
});

describe('parseOutcomeReply', () => {
  const counts = new Map([['a', outcomeTurnNumbers(4)], ['b', outcomeTurnNumbers(2)]]);
  it('keeps valid outcomes for listed turns once, and drops the rest', () => {
    const parsed = parseOutcomeReply({
      sessions: [
        { id: 'a', turns: [
          { n: 1, outcome: 'first_time', reason: 'answer_wrong', note: 'ignored' },
          { n: 2, outcome: 'after_correction', reason: 'not_a_reason', note: 'Build failed on step 3 for bob@x.com' },
          { n: 2, outcome: 'first_time', reason: 'none', note: '' },
          { n: 4, outcome: 'first_time', reason: 'none', note: '' },
          { n: 3, outcome: 'invented', reason: 'none', note: '' },
        ] },
        { id: 'zzz', turns: [{ n: 1, outcome: 'first_time', reason: 'none', note: '' }] },
      ],
    }, counts);
    expect([...parsed.keys()]).toEqual(['a']);
    const a = parsed.get('a')!;
    expect(a).toHaveLength(2);
    expect(a[0]).toEqual({ n: 1, outcome: 'first_time', reason: null, note: null });
    expect(a[1].reason).toBe('unclear');
    expect(a[1].note).not.toMatch(/\d/);
    expect(a[1].note).not.toContain('bob@x.com');
  });
  it('returns nothing for a reply of the wrong shape', () => {
    expect(parseOutcomeReply(null, counts).size).toBe(0);
    expect(parseOutcomeReply({ sessions: 'x' }, counts).size).toBe(0);
  });
});

describe('cleanMissNote', () => {
  it('removes digits, paths and links and caps the length', () => {
    expect(cleanMissNote('see C:\\repo\\file.ts and https://x.io line 42')).not.toMatch(/\d|https|C:\\/);
    expect(cleanMissNote('the composite index left a 600ms query, not the 2-4s target')).toBe('the composite index left a query, not the target');
    expect(cleanMissNote('ab')).toBeNull();
    expect(cleanMissNote(7)).toBeNull();
    expect(cleanMissNote('word '.repeat(60))!.length).toBe(MISS_NOTE_MAX);
  });
});

describe('toolName', () => {
  it('names the assistant from the surface and source', async () => {
    const { toolName } = await import('@/lib/pulse/reply-outcomes-prompt');
    expect(toolName('code', 'otel')).toBe('Claude Code');
    expect(toolName('cowork', 'compliance')).toBe('Claude Cowork');
    expect(toolName('cowork', 'chatgpt_work')).toBe('ChatGPT');
    expect(toolName('code', 'codex')).toBe('Codex');
  });
});

describe('batchSessions', () => {
  it('splits by session count and by text size', () => {
    const many = Array.from({ length: BATCH_SESSIONS + 1 }, () => ({ text: 'x' }));
    expect(batchSessions(many).map(b => b.length)).toEqual([BATCH_SESSIONS, 1]);
    const big = [{ text: 'x'.repeat(BATCH_CHARS - 10) }, { text: 'x'.repeat(20) }];
    expect(batchSessions(big)).toHaveLength(2);
    expect(batchSessions([{ text: 'x'.repeat(BATCH_CHARS * 2) }])).toHaveLength(1);
  });
});
