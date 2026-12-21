// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Targets an admin sets, read by Team coaching and So What (lib/pulse/targets-core.ts, lib/pulse/targets.ts).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildTargetRows, parseTargetPct, MIN_FIRST_TIME_ANSWERS } from '@/lib/pulse/targets-core';

describe('parseTargetPct', () => {
  it('reads a whole per cent, treats blank as the default and 0 or nonsense as no target', () => {
    expect(parseTargetPct('40')).toBe(40);
    expect(parseTargetPct(' 33.4 ')).toBe(33);
    expect(parseTargetPct('', 33)).toBe(33);
    expect(parseTargetPct('')).toBeNull();
    expect(parseTargetPct('0', 33)).toBeNull();
    expect(parseTargetPct('150')).toBeNull();
    // As the coaching plan reads the depth floor: a value that cannot be a per cent is the default.
    expect(parseTargetPct('150', 33)).toBe(33);
    expect(parseTargetPct('0.4')).toBeNull();
    expect(parseTargetPct('abc')).toBeNull();
  });
});

describe('buildTargetRows', () => {
  const all = { deepPct: 40, hardlyUsedPct: 20, firstTimePct: 60 };
  it('marks floors and ceilings on track or behind', () => {
    const rows = buildTargetRows({ surface: 'code', targets: all, deepShare: 0.45, hardlyUsedShare: 0.25, firstTime: { answers: 50, firstTime: 30 } });
    expect(rows.map(r => [r.key, r.status])).toEqual([['deep', 'on_track'], ['hardly_used', 'behind'], ['first_time', 'on_track']]);
    expect(rows[0].label).toBe('Sessions that were multi-step work');
  });
  it('counts a figure equal to its target as on track, after rounding to whole per cents', () => {
    const rows = buildTargetRows({ surface: 'cowork', targets: { deepPct: 40, hardlyUsedPct: 20, firstTimePct: null }, deepShare: 0.396, hardlyUsedShare: 0.204, firstTime: null });
    expect(rows.map(r => r.status)).toEqual(['on_track', 'on_track']);
    expect(rows[0].label).toBe('Work that was meaningful');
  });
  it('reads too few answers or a missing figure as not measured, and lists only targets that are set', () => {
    const rows = buildTargetRows({ surface: 'code', targets: { deepPct: null, hardlyUsedPct: 20, firstTimePct: 60 }, deepShare: 0.5, hardlyUsedShare: null, firstTime: { answers: MIN_FIRST_TIME_ANSWERS - 1, firstTime: 19 } });
    expect(rows.map(r => [r.key, r.status, r.value])).toEqual([['hardly_used', 'not_measured', null], ['first_time', 'not_measured', null]]);
  });
});

describe('first-time split by platform', () => {
  it('shows each platform under the figure only when more than one has answers', () => {
    const targets = { deepPct: null, hardlyUsedPct: null, firstTimePct: 60 };
    const both = buildTargetRows({ surface: 'code', targets, deepShare: null, hardlyUsedShare: null, firstTime: { answers: 50, firstTime: 30 },
      firstTimeByPlatform: [{ name: 'Claude Code', answers: 40, firstTime: 20 }, { name: 'Codex', answers: 10, firstTime: 10 }] });
    expect(both[0].split).toEqual([{ name: 'Claude Code', value: 0.5 }, { name: 'Codex', value: null }]);
    const one = buildTargetRows({ surface: 'code', targets, deepShare: null, hardlyUsedShare: null, firstTime: { answers: 50, firstTime: 30 },
      firstTimeByPlatform: [{ name: 'Claude Code', answers: 50, firstTime: 30 }, { name: 'Codex', answers: 0, firstTime: 0 }] });
    expect(one[0].split).toBeUndefined();
  });
});

describe('targetRowsFor (postgres)', () => {
  let sql: import('./helpers/sql').TestSql;
  let cleanup: () => Promise<void>;
  beforeAll(async () => {
    const { createTestDatabase } = await import('./helpers/db');
    const t = await createTestDatabase();
    sql = t.sql; cleanup = t.cleanup;
  }, 180_000);
  afterAll(async () => { if (cleanup) await cleanup(); });

  it('reads a team\u2019s first-time answers from its own people, and the Work Pulse depth floor\u2019s default', async () => {
    const { setConfigValue } = await import('@/lib/config');
    await setConfigValue('targetFirstTimePct', '50');
    await sql.run(`INSERT INTO users (id, email, department) VALUES ('a', 'a@t.local', 'Finance'), ('b', 'b@t.local', 'Sales')`);
    const now = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 25; i++) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_full, occurred_at, reply_outcome)
        VALUES (?, 's', ?, 'cowork_user_message', 'cowork', 'x', ?, ?)`, [`m${i}`, i < 20 ? 'a' : 'b', now - 3600, i < 15 ? 'first_time' : 'after_correction']);
    }
    const { targetRowsFor } = await import('@/lib/pulse/targets');
    const figures = { org: { deepShare: 0.2, hardlyUsedShare: null }, teams: [{ department: 'Finance', deepShare: 0.5, hardlyUsedShare: 0.1 }] };
    const team = await targetRowsFor('cowork', figures, 'Finance');
    // Depth floor defaults to 33 on Work Pulse; Finance: 15 of 20 first time.
    expect(team.map(r => [r.key, r.targetPct, r.status])).toEqual([['deep', 33, 'on_track'], ['first_time', 50, 'on_track']]);
    expect(team[1].value).toBe(0.75);
    const org = await targetRowsFor('cowork', figures, null);
    expect(org.map(r => r.status)).toEqual(['behind', 'on_track']);
  });
});
