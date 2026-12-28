// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// So What and Team coaching have the database add prompts up, so a big organisation's prompts never
// reach the Hub. Here a few thousand made-up prompts are added up both ways, by the database and one
// by one, and every total must be the same: tied kinds of work, prompts with no session, a person
// with two login accounts, a session two teams share, people with no department, a clock running days
// ahead, and the night the clocks change included.
import { describe, it, expect } from 'vitest';
import { hoursRows, jobRows, promptRows, sessionKinds, type OnePrompt } from './helpers/work-rows';

const sorted = (xs: object[]) => xs.map(x => JSON.stringify(Object.fromEntries(Object.entries(x)
  .map(([k, v]) => [k, typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v]).sort()))).sort();

async function runSpec(): Promise<void> {
  const { createTestDatabase } = await import('./helpers/db');
  const { sql, cleanup } = await createTestDatabase();
  try {
    const { readPromptRows, readSessionTotals } = await import('@/lib/pulse/cowork/work-groups');
    const { readSessionKinds } = await import('@/lib/pulse/cowork/judged-prompts');
    const { readHours, readJobs } = await import('@/lib/pulse/cowork/so-what-finds');
    const nowS = Date.UTC(2026, 10, 10, 12) / 1000; // the clocks went back on 25 October
    const since = nowS - 30 * 86400;

    // The same "random" numbers every run.
    let seed = 7;
    const pick = (k: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * k); };
    const kinds = ['analysis', 'basic_drafting', 'research_brief', 'connector_assisted', 'skill_invocation'];
    const departments = ['Finance', 'Legal', null, ''];
    const users = Array.from({ length: 24 }, (_, i) => ({ id: `u${i}`, department: departments[i % 4] }));
    for (const u of users) {
      await sql.run(`INSERT INTO users (id, email, display_name, department, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)`,
        [u.id, `${u.id}@example.com`, u.id, u.department, since, nowS]);
    }
    // u0 has two login accounts, in different teams: their prompts count once, in the older login's team.
    const accounts = new Map<string, string[]>([['u0', ['Finance']]]);
    for (const [i, department] of ['Finance', 'Sales'].entries()) {
      await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES (?, ?, 'x', 'pulse', ?, 'u0', ?)`,
        [`a${i}`, `a${i}@example.com`, department, since + i]);
    }

    // Added a few hundred at a time: one by one, the inserts are most of this test's time.
    const addPrompts = async (rows: Array<OnePrompt & { id: string }>) => {
      for (let i = 0; i < rows.length; i += 300) {
        const part = rows.slice(i, i + 300);
        await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at)
                       VALUES ${part.map(() => `(?, ?, ?, 'cowork_user_message', 'cowork', 'otel', 'text', ?)`).join(', ')}`,
          part.flatMap(p => [p.id, p.session_id ?? '', p.user_id, p.occurred_at]));
        await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at)
                       VALUES ${part.map(() => `(?, ?, ?, ?, 0.9, 'test', ?)`).join(', ')}`,
          part.flatMap(p => [p.id, p.user_id, p.tier, p.task_type, nowS]));
      }
    };

    const prompts: OnePrompt[] = [];
    const made: Array<OnePrompt & { id: string }> = [];
    const withSkill = new Set<string>();
    for (let i = 0; i < 1500; i++) {
      const u = users[pick(users.length)];
      const session = pick(12) === 0 ? null : pick(20) === 0 ? 'u1-shared' : `${u.id}-s${pick(12)}`;
      const at = pick(15) === 0 ? since - 1 - pick(86400) : pick(40) === 0 ? nowS + pick(6 * 86400) : since + pick(30 * 86400);
      const p = { user_id: u.id, tier: 1 + pick(3), task_type: kinds[pick(kinds.length)], session_id: session, occurred_at: at };
      made.push({ ...p, id: `m${i}`, department: null });
      if (at < since) continue;
      for (const department of accounts.get(u.id) ?? [u.department || null]) prompts.push({ ...p, department });
    }
    await addPrompts(made);
    for (const s of new Set(prompts.map(p => p.session_id).filter((x): x is string => !!x))) {
      if (pick(4) > 0) continue;
      withSkill.add(s);
      // Used twice, which must not count the session's prompts twice.
      for (const k of [0, 1]) {
        await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, occurred_at, source) VALUES (?, ?, ?, 'pack', ?, 'otel')`,
          [`k-${s}-${k}`, s, s.split('-')[0], nowS - 60]);
      }
    }

    // A skill used with no session on record belongs to none of the prompts that have none either.
    await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, occurred_at, source) VALUES ('k-none', '', 'u1', 'pack', ?, 'otel')`, [nowS - 60]);

    expect(sorted(await readPromptRows('all', since))).toEqual(sorted(promptRows(prompts)));
    expect(sorted(await readJobs('all', since))).toEqual(sorted(jobRows(prompts, withSkill)));
    const want = sessionKinds(prompts);
    expect(await readSessionKinds('all', since)).toEqual(want);
    const some = [...want.keys()].slice(0, 5);
    expect(await readSessionKinds('all', since, undefined, some)).toEqual(new Map(some.map(s => [s, want.get(s)])));
    expect(await readSessionKinds('all', since, undefined, [])).toEqual(new Map());
    for (const timezone of ['Europe/London', 'Asia/Kolkata']) {
      expect(sorted(await readHours('all', since, nowS, timezone))).toEqual(sorted(hoursRows(prompts, timezone)));
    }

    // Every session took ten minutes: each counts once for a team, however many accounts its person has.
    for (const session of want.keys()) {
      await sql.run(`INSERT INTO cowork_sessions (id, conversation_id, user_id, source, started_at) VALUES (?, ?, ?, 'otel', ?)`, [session, session, session.split('-')[0], nowS - 3600]);
      await sql.run(`INSERT INTO cowork_session_stats (session_id, user_id, computed_at, first_event_at, last_event_at, active_secs, produced_output) VALUES (?, ?, ?, ?, ?, 600, 1)`,
        [session, session.split('-')[0], nowS, nowS - 3600, nowS - 1800]);
    }
    const { times } = await readSessionTotals('all', since);
    const inTeams = [...want.values()].reduce((a, k) => a + k.departments.length, 0);
    expect(times.reduce((a, t) => a + t.sessions, 0)).toBe(inTeams);
    expect(times.reduce((a, t) => a + t.minutes, 0)).toBeCloseTo(inTeams * 10);

    // A team repeating one job with no skill, half of it with no session on record.
    for (const [i, id] of ['o1', 'o2', 'o3', 'o4'].entries()) {
      await sql.run(`INSERT INTO users (id, email, display_name, department, first_seen_at, last_seen_at) VALUES (?, ?, ?, 'Operations', ?, ?)`, [id, `${id}@example.com`, id, since, nowS]);
      const own = Array.from({ length: 10 }, (_, k) => (
        { id: `o${i}-${k}`, user_id: id, department: 'Operations', tier: 1, task_type: 'analysis', session_id: k % 2 ? `${id}-s` : null, occurred_at: nowS - 3600 }));
      await addPrompts(own);
      prompts.push(...own);
    }

    // Team coaching counts the same prompts, and lists that job: the skill used with no session is not theirs.
    const { getCoworkCoachingFigures } = await import('@/lib/pulse/cowork/coaching-figures');
    const coaching = await getCoworkCoachingFigures('all', nowS);
    for (const team of coaching.teams) {
      const own = prompts.filter(p => (p.department || 'No department') === team.department);
      expect(team.prompts).toBe(own.length);
      expect(team.sessions).toBe(new Set(own.map(p => p.session_id).filter(Boolean)).size);
    }
    expect(coaching.teams.find(t => t.department === 'Operations')!.repeated).toMatchObject([{ taskType: 'analysis', prompts: 40, people: 4 }]);
  } finally {
    await cleanup();
  }
}

describe('prompts added up by the database', () => {
  it('match the same prompts added up one by one', runSpec, 60_000);
});
