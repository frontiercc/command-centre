// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// One person starting two Cowork sessions almost at once, with telemetry that carries no words:
// the size of each session and its tools say which transcript is which, so no prompt is counted
// twice or lost and the words almost always go to their own session.
import { describe, it, expect } from 'vitest';
import { matchTurns, MATCH_WINDOW_S, type OtelPromptRow } from '@/lib/compliance/session-sync';

const TOOLS = ['Read', 'Write', 'Bash', 'WebSearch', 'Edit', 'Grep', 'Artifact', 'Glob'];
/** Made-up sessions from a fixed seed, so every run is the same. */
function random(seed: number) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

/** `apart`: most seconds between the two starts. `late`: most seconds telemetry's first prompt is behind. */
function run(apart: number, late: number) {
  const r = random(7);
  const count = { prompts: 0, wrong: 0, twice: 0, lost: 0 };
  for (let i = 0; i < 1500; i++) {
    const make = (key: string, start: number) => {
      const n = 1 + Math.floor(r() * 4), tools = TOOLS.filter(() => r() < 0.3);
      const turns = [], rows: OtelPromptRow[] = [];
      let t = start;
      for (let j = 0; j < n; j++) {
        turns.push({ messageId: `${key}${j}`, occurredAt: Math.floor(t), text: `${key}${j}`, reply: null, replyAt: null, tools: tools.filter((_, x) => x % n === j).map(name => ({ name, success: true })) });
        rows.push({ id: `o-${key}${j}`, session_id: `S${key}`, occurred_at: Math.floor(t + r() * (j === 0 ? late : 3)), content_full: '<REDACTED>', content_preview: '<REDACTED>', compliance_message_id: null, reply_opening: null });
        t += 30 + r() * 400;
      }
      return { turns, rows, tools };
    };
    const a = make('a', 1e6), b = make('b', 1e6 + r() * apart);
    const sent = [...a.rows, ...b.rows].sort((x, y) => x.occurred_at - y.occurred_at);
    const facts = new Map([a, b].map(x => [x.rows[0].session_id, { prompts: x.rows.length, tools: new Set(x.tools) }]));
    for (const { turns } of r() < 0.5 ? [a, b] : [b, a]) {
      const lo = turns[0].occurredAt - MATCH_WINDOW_S, hi = turns[turns.length - 1].occurredAt + MATCH_WINDOW_S;
      const { byTurn, covered } = matchTurns(turns, sent.filter(x => x.occurred_at >= lo && x.occurred_at <= hi), null, facts);
      for (const t of turns) {
        count.prompts++;
        const row = byTurn.get(t.messageId);
        if (row) { if (row.id !== `o-${t.messageId}`) count.wrong++; row.compliance_message_id = t.messageId; }
        else if (covered.some(c => c.at - t.occurredAt <= MATCH_WINDOW_S) && !covered.some(c => c.other && Math.abs(c.at - t.occurredAt) <= MATCH_WINDOW_S)) count.lost++;
        else count.twice++;
      }
    }
  }
  return count;
}

describe('two Cowork sessions started almost at once', () => {
  it.each([[1, 2], [20, 2], [20, 60]])('within %i s, telemetry up to %i s behind', (apart, late) => {
    const c = run(apart, late);
    expect(c.twice).toBe(0);
    expect(c.lost).toBe(0);
    expect(c.wrong / c.prompts).toBeLessThan(0.015);
  });
});
