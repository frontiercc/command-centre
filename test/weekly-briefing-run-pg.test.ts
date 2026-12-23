// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The weekly personal briefings: a few at once, carried on after a restart for the same week and
// only the people left, each person tried once, and stopped when this Hub no longer runs the jobs.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const model = vi.hoisted(() => ({ asked: [] as string[], now: 0, most: 0, fail: new Set<string>(), after: null as null | (() => void), down: false, never: '' }));
vi.mock('@/lib/anthropic/credential', () => ({ getClaudeCredential: async () => 'k' }));
vi.mock('@/lib/anthropic/grounded-json', async (orig) => ({
  ...(await orig<typeof import('@/lib/anthropic/grounded-json')>()),
  createGroundedJson: vi.fn(async ({ userMessage }: { userMessage: string }) => {
    const who = /Person \d+/.exec(userMessage)?.[0] ?? '?';
    model.asked.push(who);
    model.most = Math.max(model.most, ++model.now);
    await new Promise(r => setTimeout(r, 200));
    model.now--;
    model.after?.();
    if (model.down || model.never === who) throw new Anthropic.APIConnectionError({ message: 'no answer' });
    if (model.fail.has(who)) throw new Error('refused');
    return { value: { paragraphs: ['a', 'b', 'c'], suggestion: null } };
  }),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
let run: typeof import('@/lib/pulse/briefings/weekly').runWeeklyBriefingJob;
let config: typeof import('@/lib/config');
const PEOPLE = 12;
// Sunday 20 December 2026, 22:30 server time, and moments after it.
const SUNDAY = new Date(2026, 11, 20, 22, 30);
const later = (hours: number) => new Date(SUNDAY.getTime() + hours * 3600_000);

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  ({ runWeeklyBriefingJob: run } = await import('@/lib/pulse/briefings/weekly'));
  config = await import('@/lib/config');
  const at = Math.floor(SUNDAY.getTime() / 1000) - 3600;
  for (let i = 1; i <= PEOPLE; i++) {
    await sql.run(`INSERT INTO users (id, email, display_name, source) VALUES (?, ?, ?, 'otel')`, [`p${i}`, `p${i}@test.local`, `Person ${i}`]);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, occurred_at) VALUES (?, 's', ?, 'cowork_user_message', 'cowork', ?)`, [`m${i}`, `p${i}`, at]);
    await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classifier_status, classified_at) VALUES (?, ?, 2, 'analysis', 0.9, 'x', 'classified', ?)`, [`m${i}`, `p${i}`, at]);
  }
});
afterAll(async () => cleanup?.());
beforeEach(async () => {
  Object.assign(model, { asked: [], now: 0, most: 0, fail: new Set(), after: null, down: false, never: '' });
  await sql.run('DELETE FROM pulse_briefings');
  await config.setConfigValue('pulseWeeklyBriefingLastRun', '');
  await config.setConfigValue('pulseWeeklyBriefingRun', '');
});
const written = async () => (await sql.all<{ id: string; n: number }>('SELECT scope_id AS id, COUNT(*) AS n FROM pulse_briefings GROUP BY 1')).map(r => Number(r.n));

describe('weekly briefings', () => {
  it('writes one for everyone, four at a time, once a week', async () => {
    expect(await run({ now: SUNDAY })).toEqual({ users: PEOPLE, succeeded: PEOPLE, failed: 0, rejected: 0 });
    expect(await written()).toEqual(Array(PEOPLE).fill(1));
    expect(model.most).toBe(4);
    expect(await run({ now: later(1) })).toBeNull();
    expect(model.asked).toHaveLength(PEOPLE);
  });

  it('is due on Sundays from 22:00 only', async () => {
    expect(await run({ now: later(-1) })).toBeNull();
    expect(await run({ now: later(12) })).toBeNull();
    expect(model.asked).toHaveLength(0);
  });

  it('cut short, carries on the next day with only the people left, for the same week', async () => {
    let on = true;
    model.after = () => { if (model.asked.length >= 5) on = false; };
    expect(await run({ now: SUNDAY, shouldContinue: () => on })).toBeNull();
    // Those Claude was still answering are left for whoever carries on.
    const first = (await written()).length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(PEOPLE);
    const askedFirst = model.asked.length;

    model.after = null;
    expect(await run({ now: later(10) })).toEqual({ users: PEOPLE, succeeded: PEOPLE, failed: 0, rejected: 0 });
    expect(model.asked.length - askedFirst).toBe(PEOPLE - first);
    expect(await written()).toEqual(Array(PEOPLE).fill(1));
    expect(Number((await sql.get<{ n: number }>('SELECT COUNT(DISTINCT period_end) AS n FROM pulse_briefings'))!.n)).toBe(1);
  });

  it('tries a person who fails once, and still counts them after a restart', async () => {
    model.fail.add('Person 3');
    let on = true;
    model.after = () => { if (model.asked.includes('Person 3') && model.asked.length >= 6) on = false; };
    expect(await run({ now: SUNDAY, shouldContinue: () => on })).toBeNull();
    model.after = null;
    model.fail.clear();
    const end = await run({ now: later(2) });
    expect(end!.users).toBe(PEOPLE);
    expect(end!.succeeded + end!.failed).toBe(PEOPLE);
    expect(await run({ now: later(3) })).toBeNull();
  });

  it('notes who failed without keeping their id', async () => {
    model.fail.add('Person 3');
    let saved = '';
    model.after = () => { if (model.asked.length === PEOPLE) void config.getConfigValue('pulseWeeklyBriefingRun').then(v => { saved = String(v); }); };
    expect(await run({ now: SUNDAY })).toEqual({ users: PEOPLE, succeeded: PEOPLE - 1, failed: 1, rejected: 0 });
    expect(model.asked.filter(a => a === 'Person 3')).toHaveLength(1);
    await vi.waitFor(() => expect(saved).toContain('"failed":['));
    expect(saved).not.toContain('"p3"');
    expect(await config.getConfigValue('pulseWeeklyBriefingRun')).toBe('');
  });

  it('marks nobody failed when Claude cannot be reached, and carries on ten minutes later', async () => {
    model.down = true;
    await expect(run({ now: SUNDAY })).rejects.toThrow('carry on in 10 minutes');
    expect(model.asked.length).toBeLessThanOrEqual(4);
    expect(await run({ now: later(0.1) })).toBeNull(); // six minutes on: still waiting
    await expect(run({ now: later(0.2) })).rejects.toThrow('carry on in 20 minutes');
    model.down = false;
    expect(await run({ now: later(0.4) })).toBeNull();
    expect(await run({ now: later(0.6) })).toEqual({ users: PEOPLE, succeeded: PEOPLE, failed: 0, rejected: 0 });
  });

  it('one person whose request never gets through is given up on, once everyone else has theirs', async () => {
    model.never = 'Person 5';
    let end = null;
    for (let i = 0; i < 12 && !end; i++) end = await run({ now: later(i * 3) }).catch(() => null);
    expect(end).toEqual({ users: PEOPLE, succeeded: PEOPLE - 1, failed: 1, rejected: 0 });
    expect(model.asked.filter(a => a === 'Person 5').length).toBeLessThanOrEqual(8);
  });

  it('writes one each when a second Hub takes over while the first is still waiting on Claude', async () => {
    let on = true;
    let second: Promise<unknown> | null = null;
    model.after = () => {
      if (model.asked.length < 4 || second) return;
      on = false;
      second = run({ now: later(0.01) });
    };
    await run({ now: SUNDAY, shouldContinue: () => on });
    await second;
    expect(await written()).toEqual(Array(PEOPLE).fill(1));
  });

  it('drops a run cut short too long ago', async () => {
    await run({ now: SUNDAY, shouldContinue: () => false });
    expect(await run({ now: later(6 * 24) })).toBeNull();
    expect(model.asked).toHaveLength(0);
  });
});
