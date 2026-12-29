// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Work Pulse So What: the two groups, the finds, what each card recommends and the follow-up.
 * Pure functions, so no database.
 */
import { HARDLY_USED_BASIS } from '@/lib/pulse/hardly-used';
import { describe, it, expect } from 'vitest';
import { groupFor, groupsFrom, groupsByTeam, peopleFrom, totalSessions, type Person, type WorkData } from '@/lib/pulse/cowork/work-groups';
import { evenings, keyPeople, outOfHours, rolloutsFrom, standardJobs, timeFreed } from '@/lib/pulse/cowork/so-what-finds';
import {
  backfillCard, buildSoWhat, EVERYONE, eveningsCard, expandCard, keyPeopleCard, rarelyUsedCard, followUpSentence, hireCard, measureSentence, timeFreedCard,
  refusalFor, standardJobCard, workDecisions, DECISION_PREFIX, MAX_FOUND,
} from '@/lib/pulse/cowork/so-what';
import { hoursRows, jobRows, promptRows, sessionKinds, type OnePrompt } from './helpers/work-rows';
import type { DecisionRecord } from '@/lib/pulse/code/decision-log';
import type { WorkSession } from '@/lib/pulse/cowork/work-sessions';

const NOW = 1_700_000_000;
const DAY = 86400;

let seq = 0;
const someone = (over: Partial<Person>): Person => ({
  userId: `u${++seq}`, department: 'Finance', prompts: 20, deepPrompts: 15, sessions: 6, measured: 6, produced: 3, ...over,
});

/** A team where the first group's sessions produce something far more often than the second's. */
function team(over: { deep?: number; shallow?: number; deepProduced?: number; shallowProduced?: number; light?: number; hardly?: number } = {}) {
  const { deep = 4, shallow = 4, deepProduced = 4, shallowProduced = 1, light = 0, hardly = 0 } = over;
  return groupsFrom('Finance', [
    ...Array.from({ length: deep }, () => someone({ deepPrompts: 15, produced: deepProduced })),
    ...Array.from({ length: shallow }, () => someone({ deepPrompts: 5, produced: shallowProduced })),
    ...Array.from({ length: light }, () => someone({ prompts: 6, deepPrompts: 3 })),
    ...Array.from({ length: hardly }, () => someone({ sessions: 1 })),
  ]);
}

describe('who goes in which group (Team coaching\'s rule)', () => {
  it('leaves out someone with fewer than two sessions, and someone with too few prompts to judge', () => {
    expect(groupFor(30, 30, 1)).toBe('hardly');
    expect(groupFor(9, 9, 5)).toBe('light');
  });
  it('needs more than half of at least ten prompts to be meaningful work', () => {
    expect(groupFor(10, 6, 2)).toBe('deep');
    expect(groupFor(10, 5, 2)).toBe('shallow');
  });
});

describe('the comparison', () => {
  it('compares the share of measured sessions that produced something', () => {
    const g = team();
    expect(g.verdict).toBe('ok');
    expect(g.deep.share).toBeCloseTo(4 / 6);
    expect(g.shallow.share).toBeCloseTo(1 / 6);
    expect(g.gap).toBeCloseTo(0.5);
  });
  it('is too few to tell under three people a group, and says so', () => {
    const g = team({ shallow: 2 });
    expect(g.verdict).toBe('too_few');
    expect(g.gap).toBeNull();
    expect(refusalFor(g)).toMatch(/Too few people to compare/);
  });
  it('cannot compare when too little was measured, never treating unmeasured as producing nothing', () => {
    const g = groupsFrom('Finance', [
      ...Array.from({ length: 3 }, () => someone({ deepPrompts: 15, measured: 1, produced: 1 })),
      ...Array.from({ length: 3 }, () => someone({ deepPrompts: 2, measured: 1, produced: 0 })),
    ]);
    expect(g.verdict).toBe('not_measured');
    expect(g.deep.share).toBeNull();
    expect(refusalFor(g)).toMatch(/Too little to compare yet/);
  });
  it('counts people in neither group', () => {
    const g = team({ light: 2, hardly: 3 });
    expect(g.light).toBe(2);
    expect(g.hardly).toBe(3);
    expect(g.deep.people + g.shallow.people).toBe(8);
  });
});

describe('reading people from the window', () => {
  it('counts prompts, meaningful prompts and measured sessions per person, by team', () => {
    const rows: OnePrompt[] = [
      { user_id: 'a', department: 'Legal', tier: 2, task_type: 'analysis', session_id: 's1', occurred_at: NOW },
      { user_id: 'a', department: 'Legal', tier: 1, task_type: 'analysis', session_id: 's1', occurred_at: NOW },
      { user_id: 'b', department: null, tier: 3, task_type: 'analysis', session_id: 's2', occurred_at: NOW },
    ];
    const sessions: WorkSession[] = [
      { sessionId: 's1', userId: 'a', department: 'Legal', platform: 'claude_work', activeSecs: 60, humanMinutes: null, produced: true, lastAt: null, outputs: null, product: null },
      { sessionId: 's2', userId: 'b', department: null, platform: 'chatgpt', activeSecs: 60, humanMinutes: null, produced: null, lastAt: null, outputs: null, product: null },
    ];
    const data: WorkData = { rows: promptRows(rows), ...totalSessions(sessions, sessionKinds(rows)), sessionsByUser: new Map([['a', 3], ['b', 1]]) };
    const people = peopleFrom(data);
    const a = people.find(p => p.userId === 'a')!;
    expect(a).toMatchObject({ prompts: 2, deepPrompts: 1, sessions: 3, measured: 1, produced: 1, department: 'Legal' });
    const b = people.find(p => p.userId === 'b')!;
    expect(b).toMatchObject({ department: 'No department', measured: 0, produced: 0 });
    // "No department" is not a team: its people are read, but it gets no card.
    expect(groupsByTeam(people).map(g => g.department)).toEqual(['Legal']);
  });
});

describe('decisions saved before the page stopped recommending a hire', () => {
  it('still show what was chosen and what the page recommended that day', () => {
    const saved: DecisionRecord = {
      card: 'hire', department: 'Finance', recommended: 'go', chosen: 'go', headline: 'Finance asked for 1 hire. Approve it.', note: null,
      decidedBy: 'lead@example.com', decidedAt: NOW - DAY, lookAgainAt: NOW + 29 * DAY, figures: { deepPeople: 4, shallowPeople: 4, deepShare: 0.3, shallowShare: 0.3 },
    };
    const c = hireCard(team({ deepProduced: 2, shallowProduced: 2 }), 1, saved, NOW);
    expect(c.decided).toMatchObject({ chosen: 'go', recommended: 'go', by: 'lead@example.com' });
    expect(c.buttons.go).toBe('Approve the hire');
    expect(c.headline).not.toMatch(/Approve/);
    // The team has a gap now, but the words stay the ones chosen from that day.
    expect(hireCard(team(), 1, { ...saved, chosen: 'hold' }, NOW).buttons).toEqual({ go: 'Approve the hire', hold: 'Hold' });
    expect(hireCard(team({ deepProduced: 2, shallowProduced: 2 }), 1, { ...saved, recommended: 'hold', chosen: 'hold' }, NOW).buttons.hold).toBe('Coach first');
  });
});

describe('the hire and replace cards', () => {
  it('holds the hires while there is a gap, and says it cannot size it', () => {
    const c = hireCard(team(), 2, undefined, NOW);
    expect(c.recommended).toBe('hold');
    expect(c.headline).toBe('Finance asked for 2 hires. Coach the 4 first.');
    expect(c.body.join(' ')).toMatch(/mostly do Meaningful or Frontier work: /);
    expect(c.body.join(' ')).toMatch(/The other 4 mostly do Administrative work: /);
    expect(c.buttons.hold).toBe('Coach first');
    expect(c.body.join(' ')).not.toMatch(/—/);
  });
  it('never recommends approving: with no gap it says what it cannot see and leaves the choice', () => {
    const c = hireCard(team({ deepProduced: 2, shallowProduced: 2 }), 1, undefined, NOW);
    expect(c.recommended).toBe('none');
    expect(c.headline).toBe('Finance asked for 1 hire. There is no gap to coach.');
    expect(c.body.slice(1)).toEqual(['Coaching the others would not close a gap here.', 'This page cannot see whether the team has too much work.']);
    expect(c.buttons).toEqual({ go: 'Approve the hire', hold: 'Hold' });
    expect(c.body[0]).toMatch(/no more often than the other 4 \(33% against 33%\)/);
  });
  it('never says "no more often" when the first group does produce more, just under the gap', () => {
    // 60 sessions a group: 9 and 6 produced something, 15% against 10%.
    const g = groupsFrom('Finance', [
      ...Array.from({ length: 3 }, () => someone({ deepPrompts: 15, measured: 20, produced: 3 })),
      ...Array.from({ length: 3 }, () => someone({ deepPrompts: 2, measured: 20, produced: 2 })),
    ]);
    const c = hireCard(g, 1, undefined, NOW);
    expect(c.recommended).toBe('none');
    expect(c.body[0]).toBe('The 3 who mostly do Meaningful or Frontier work make something a little more often than the other 3 (15% against 10%).');
  });
  it('refuses rather than guesses on a small team', () => {
    const c = hireCard(team({ deep: 1 }), 2, undefined, NOW);
    expect(c.refusal).not.toBeNull();
  });
  it('refuses when neither group made anything, rather than approving on 0% against 0%', () => {
    const g = team({ deepProduced: 0, shallowProduced: 0 });
    expect(g.verdict).toBe('no_output');
    expect(g.gap).toBeNull();
    for (const c of [hireCard(g, 2, undefined, NOW), backfillCard(g, undefined, NOW)]) {
      expect(c.refusal).toBe('There is nothing to compare: no session in either group made something in the last 30 days.');
      expect(c.headline).not.toMatch(/Approve|Replace/);
    }
    // One group with something made is still a comparison.
    expect(team({ deepProduced: 0, shallowProduced: 1 }).verdict).toBe('ok');
  });
  it('says replace them when nothing in the team makes up the difference', () => {
    expect(backfillCard(team({ deepProduced: 2, shallowProduced: 2 }), undefined, NOW).headline).toBe('Someone has left Finance. There is no gap to coach.');
    expect(backfillCard(team(), undefined, NOW).recommended).toBe('hold');
  });
});

describe('See the work behind this', () => {
  it('opens the team it is about, and gives no link where no page shows that work', () => {
    expect(hireCard(team(), 1, undefined, NOW).link).toBe('/pulse/dept?dept=Finance');
    expect(backfillCard(team(), undefined, NOW).link).toBe('/pulse/dept?dept=Finance');
    expect(keyPeopleCard({ department: 'R&D', people: 6, holders: 1, share: 0.7, soloKinds: 0 }, undefined, NOW).link).toBe('/pulse/coaching?department=R%26D');
    expect(expandCard([{ month: '2023-10', people: 6, reached: 4, weeksToHalf: 3 }], undefined, NOW)!.link).toBeNull();
    expect(rarelyUsedCard({ page: 'work', vendor: 'all', people: 5, claudeSeats: 5, costAMonth: null, days: 90 }, undefined, NOW).link).toBeNull();
    expect(timeFreedCard({ department: 'Finance', taskType: 'analysis', label: 'analysis', people: 4, beforeMinutes: 30, nowMinutes: 10, beforeFrom: NOW - 90 * DAY, sessions: 20, hoursAMonth: 6, compared: ['cowork'], onlyIn: null, nowByTool: {}, nowOverall: 10 }, undefined, NOW).link).toBeNull();
    expect(eveningsCard({ department: 'Finance', people: 6, peopleOutOfHours: 4, share: 0.4, orgShare: 0.1, timezone: 'Europe/London' }, undefined, NOW).link).toBeNull();
  });
});

describe('the follow-up', () => {
  it('says since then, never because of', () => {
    const s = followUpSentence(
      { deepPeople: 3, shallowPeople: 5, deepShare: 0.6, shallowShare: 0.2 },
      { deepPeople: 5, shallowPeople: 3, deepShare: 0.6, shallowShare: 0.35 },
    );
    expect(s).toMatch(/^Since then, 5 of 8/);
    expect(s).toMatch(/make something in 35% of their sessions, against 20% then/);
    expect(s).not.toMatch(/because/i);
  });
  it('uses the current label, so a decision saved under an older one still reads well', () => {
    const then = { label: 'Weeks for half a wave to get there', value: 6.8, unit: ' weeks', lowerIsBetter: true };
    const now = { ...then, label: 'The time for half a wave to get there', value: 0 };
    expect(measureSentence(then, now)).toBe('Since then, the time for half a wave to get there has gone from 6.8 weeks to under a week, which is the way this card aimed for.');
  });
  it('says plainly when the figure is about where it was', () => {
    const m = { label: 'People who have hardly used it', value: 5, unit: '', lowerIsBetter: true };
    expect(measureSentence(m, { ...m, value: 5.1 })).toMatch(/about where it was/);
    expect(measureSentence({ label: 'Weeks for half a wave to get there', value: 6.8, unit: ' weeks', lowerIsBetter: true },
      { label: 'Weeks for half a wave to get there', value: 0, unit: ' weeks', lowerIsBetter: true })).toMatch(/to under a week, which is the way this card aimed for/);
  });
});

describe('the finds', () => {
  const row = (user: string, dept: string, kind: string, tier: number, session: string, at = NOW): OnePrompt =>
    ({ user_id: user, department: dept, tier, task_type: kind, session_id: session, occurred_at: at });

  it('finds work several people repeat with no skill, and times it only with five sessions a side', () => {
    const rows: OnePrompt[] = [];
    const sessions: WorkSession[] = [];
    for (let i = 0; i < 12; i++) {
      const deep = i < 6;
      rows.push(row(`p${i % 4}`, 'Finance', 'research_brief', deep ? 2 : 1, `s${i}`));
      sessions.push({ sessionId: `s${i}`, userId: `p${i % 4}`, department: 'Finance', platform: 'claude_chat', activeSecs: deep ? 600 : 1800, humanMinutes: null, produced: false, lastAt: null, outputs: null, product: null });
    }
    const [job] = standardJobs(jobRows(rows), totalSessions(sessions, sessionKinds(rows)).times);
    expect(job).toMatchObject({ department: 'Finance', taskType: 'research_brief', people: 4, prompts: 12, sessions: 12 });
    expect(job.deepMinutes).toBe(10);
    expect(job.otherMinutes).toBe(30);
    expect(job.measuredHours).toBeCloseTo(4);
    // One session with a skill and it is no longer work with no skill behind it.
    expect(standardJobs(jobRows(rows, new Set(['s3'])), totalSessions(sessions, sessionKinds(rows)).times)).toHaveLength(0);
    // ...unless a leader has decided on it, so its follow-up can still be read.
    expect(standardJobs(jobRows(rows, new Set(['s3'])), totalSessions(sessions, sessionKinds(rows)).times, (card, d) => card === 'standard_job:research_brief' && d === 'Finance')[0].skillShare).toBeCloseTo(1 / 12);
    const card = standardJobCard(job, undefined, NOW);
    expect(card.body.join(' ')).toMatch(/a session of it took 10 minutes\. Otherwise it took 30 minutes\./);
  });

  it('finds a team where two people hold most of the meaningful work', () => {
    const rows: OnePrompt[] = [];
    // 15 and 12 of 30: neither alone holds 60%, the two together do.
    for (let i = 0; i < 15; i++) rows.push(row('a', 'Legal', 'analysis', 2, `a${i}`));
    for (let i = 0; i < 12; i++) rows.push(row('b', 'Legal', 'analysis', 2, `b${i}`));
    for (const u of ['c', 'd', 'e']) rows.push(row(u, 'Legal', 'analysis', 2, `${u}1`), row(u, 'Legal', 'basic_drafting', 1, `${u}2`));
    const [k] = keyPeople(promptRows(rows));
    expect(k).toMatchObject({ department: 'Legal', people: 5, holders: 2 });
    expect(k.share).toBeCloseTo(27 / 30);
  });

  it('finds time freed only when a session of the work is clearly quicker than two months ago', () => {
    const window = (prefix: string, mins: number, count = 6) => {
      const rows: OnePrompt[] = [];
      const sessions: WorkSession[] = [];
      for (let i = 0; i < 6; i++) {
        rows.push(row(`p${i % 3}`, 'HR', 'template_population', 1, `${prefix}${i}`));
        sessions.push({ sessionId: `${prefix}${i}`, userId: `p${i % 3}`, department: 'HR', platform: 'claude_chat', activeSecs: mins * 60, humanMinutes: null, produced: null, lastAt: null, outputs: null, product: null });
      }
      return { rows: promptRows(rows), times: totalSessions(sessions.slice(0, count), sessionKinds(rows)).times };
    };
    const before = { ...window('b', 40), from: NOW - 90 * DAY };
    const [t] = timeFreed(window('n', 15), before);
    expect(t).toMatchObject({ department: 'HR', taskType: 'template_population', people: 3, beforeMinutes: 40, nowMinutes: 15, sessions: 6 });
    expect(t.hoursAMonth).toBeCloseTo(2.5);
    const card = timeFreedCard(t, undefined, NOW);
    // The earlier window is named by its end date, not a month.
    expect(card.body[0]).toBe('A session of template population now takes 15 minutes, down from 40 minutes in the 30 days to 15 September.');
    expect(card.body[1]).toBe('At 6 sessions a month, that is about 2.5 hours less session time a month.');
    expect(card.headline).toBe('Ask why sessions of template population in HR are shorter.');
    expect(`${card.headline} ${card.body.join(' ')}`).not.toMatch(/freed|has back/);
    // A decision made under the earlier wording still shows, with the button it was made with.
    const saved = { card: 'time_freed:template_population', department: 'HR', recommended: 'go', chosen: 'go', headline: 'Decide what HR does with the time template population has freed.',
      note: null, decidedBy: 'a@test.local', decidedAt: NOW - DAY, lookAgainAt: NOW + 29 * DAY, figures: { measure: card.measure } } as unknown as DecisionRecord;
    expect(timeFreedCard(t, saved, NOW)).toMatchObject({ cardId: card.cardId, buttons: { go: 'Plan for the time' }, decided: { chosen: 'go' } });
    expect(card.buttons.go).toBe('Look into it');
    // A little quicker is not time freed; too few sessions is not a comparison.
    expect(timeFreed(window('n', 36), before)).toHaveLength(0);
    expect(timeFreed(window('n', 15, 4), before)).toHaveLength(0);
  });

  describe('time freed, tool by tool', () => {
    // [tool, sessions, minutes each] of one team's one kind of work in a window.
    type Use = [WorkSession['platform'], number, number, string?];
    const window = (prefix: string, uses: Use[]) => {
      const rows: OnePrompt[] = [];
      const sessions: WorkSession[] = [];
      uses.forEach(([platform, count, mins, product], u) => {
        for (let i = 0; i < count; i++) {
          const sessionId = `${prefix}${u}-${i}`;
          rows.push(row(`p${i % 3}`, 'HR', 'template_population', 1, sessionId));
          sessions.push({ sessionId, userId: `p${i % 3}`, department: 'HR', platform, activeSecs: mins * 60, humanMinutes: null, produced: null, lastAt: null, outputs: null, product: product ?? null });
        }
      });
      return { rows: promptRows(rows), times: totalSessions(sessions, sessionKinds(rows)).times };
    };
    const earlier = (uses: Use[]) => ({ ...window('b', uses), from: NOW - 90 * DAY });
    const keep = () => true;

    it('frees nothing when the work only moved to a tool with shorter sessions', () => {
      const before = earlier([['claude_work', 20, 40], ['chatgpt', 5, 10]]);
      expect(timeFreed(window('n', [['claude_work', 5, 40], ['chatgpt', 20, 10]]), before)).toHaveLength(0);
      // Nor when it moved from Claude Cowork to Claude in Office, which share a store.
      expect(timeFreed(window('n', [['claude_work', 5, 40], ['claude_work', 20, 10, 'excel']]), earlier([['claude_work', 20, 40], ['claude_work', 5, 10, 'excel']]))).toHaveLength(0);
    });
    it('adds up what each tool freed, and the minutes agree with the hours', () => {
      const [t] = timeFreed(window('n', [['claude_work', 6, 20], ['chatgpt', 12, 5]]), earlier([['claude_work', 12, 40], ['chatgpt', 6, 10]]));
      expect(t.hoursAMonth).toBeCloseTo((6 * 20 + 12 * 5) / 60);
      expect(t).toMatchObject({ sessions: 18, compared: ['chatgpt', 'cowork'], onlyIn: null });
      expect(t.beforeMinutes).toBeCloseTo(20);
      expect(t.nowMinutes).toBeCloseTo(10);
      expect(timeFreedCard(t, undefined, NOW).caption).toContain('Each tool is compared with itself.');
    });
    it('needs five sessions of a tool in both windows, and names the one tool it could compare', () => {
      const [t] = timeFreed(window('n', [['claude_work', 6, 15], ['chatgpt', 9, 5]]), earlier([['claude_work', 6, 40], ['chatgpt', 4, 50]]));
      expect(t).toMatchObject({ sessions: 6, compared: ['cowork'], beforeMinutes: 40, nowMinutes: 15 });
      expect(timeFreedCard(t, undefined, NOW).body[0]).toContain('A session of template population in Claude Cowork now takes 15 minutes, down from 40 minutes');
    });

    const decidedOn = (measure: unknown): DecisionRecord => ({
      id: 1, card: 'time_freed:template_population', department: 'HR', recommended: 'go', chosen: 'go', headline: 'h',
      figures: { measure } as Record<string, unknown>, note: null, decidedBy: 'a@test.local', decidedAt: NOW - 40 * DAY, lookAgainAt: NOW - 10 * DAY,
    } as unknown as DecisionRecord);
    const sentence = (t: Parameters<typeof timeFreedCard>[0], measure: unknown) => timeFreedCard(t, decidedOn(measure), NOW).decided!.followUp!.sentence;

    it('follows a decision up tool by tool, so a change of tools is not a change of time', () => {
      const [then] = timeFreed(window('n', [['claude_work', 6, 20], ['chatgpt', 6, 5]]), earlier([['claude_work', 6, 40], ['chatgpt', 6, 10]]));
      const saved = JSON.parse(JSON.stringify(timeFreedCard(then, undefined, NOW).measure));
      const [now] = timeFreed(window('m', [['claude_work', 5, 20], ['chatgpt', 40, 5]]), earlier([['claude_work', 6, 20], ['chatgpt', 6, 5]]), keep);
      expect(sentence(now, saved)).toBe('A session took 12.5 minutes when you decided, and takes 12.5 minutes now.');
    });
    it('reads a decision saved before tools were kept against the average it was saved as', () => {
      const [now] = timeFreed(window('m', [['claude_work', 5, 30], ['chatgpt', 15, 10]]), earlier([['claude_work', 6, 30], ['chatgpt', 6, 10]]), keep);
      expect(sentence(now, { label: 'The time a session takes', value: 30, unit: ' minutes', lowerIsBetter: true }))
        .toBe('A session took 30 minutes when you decided, and takes 15 minutes now.');
    });
    it('keeps a decided card, without a made-up comparison, once no tool can be compared', () => {
      const before = earlier([['claude_work', 8, 40]]);
      const moved = window('m', [['chatgpt', 8, 10]]);
      expect(timeFreed(moved, before)).toHaveLength(0);
      const [t] = timeFreed(moved, before, keep);
      expect(t).toMatchObject({ beforeMinutes: null, nowMinutes: null, hoursAMonth: 0 });
      expect(timeFreedCard(t, undefined, NOW).body).toEqual(['No one tool had enough sessions of template population in both periods to compare.']);
      expect(sentence(t, { label: 'x', value: 40, unit: ' minutes', lowerIsBetter: true, byTool: { cowork: { sessions: 8, minutes: 320 } } })).toBe('No one tool was used enough for it both then and now to compare.');
    });
    it('never says down from, or time back, once sessions have got slower', () => {
      const at = (mins: number) => {
        const [t] = timeFreed(window('m', [['claude_work', 6, mins]]), earlier([['claude_work', 6, 40]]), keep);
        const card = timeFreedCard(t, undefined, NOW);
        return `${card.body.join(' ')} ${card.caption}`;
      };
      expect(at(55)).toContain('now takes 55 minutes, up from 40 minutes in the 30 days to 15 September. Its sessions are not shorter now.');
      expect(at(55)).not.toMatch(/down from|less session time|time saved/);
      expect(at(40)).toContain('now takes 40 minutes, the same as in the 30 days to 15 September. Its sessions are not shorter now.');
      expect(at(15)).toContain('down from 40 minutes');
      expect(at(15)).toContain('It may be time saved, or the same work split into more, shorter sessions.');
    });
    it('compares a repeated job\u2019s deep sessions with the rest in the same tool only', () => {
      const time = (tool: 'cowork' | 'chatgpt', deep: boolean, sessions: number, each: number) => ({ department: 'HR', taskType: 'template_population', tool, deep, sessions, minutes: sessions * each });
      const job = { department: 'HR', task_type: 'template_population', prompts: 30, people: 3, sessions: 30, prompts_with_skill: 0, sessions_with_skill: 0 };
      // Each tool takes the same time either way; the deep sessions are just mostly in the longer one.
      const [level] = standardJobs([job], [time('cowork', true, 15, 40), time('chatgpt', true, 5, 10), time('cowork', false, 5, 40), time('chatgpt', false, 15, 10)]);
      expect(level.deepMinutes).toBeCloseTo(level.otherMinutes!);
      expect(standardJobCard(level, undefined, NOW).caption).toContain('Each tool is compared with itself.');
      // No tool with five sessions of each kind: no comparison, and the total time still shows.
      const [apart] = standardJobs([job], [time('cowork', true, 15, 40), time('chatgpt', false, 15, 10)]);
      expect(apart).toMatchObject({ deepMinutes: null, otherMinutes: null, measuredHours: 12.5 });
      // One tool to compare: named.
      const [one] = standardJobs([job], [time('cowork', true, 5, 30), time('cowork', false, 5, 20), time('chatgpt', false, 15, 10)]);
      expect(standardJobCard(one, undefined, NOW).body.at(-1)).toMatch(/^In Claude Cowork, a session of it done as .* took 30 minutes\. Otherwise it took 20 minutes\.$/);
    });
    it('still adds a repeated job\u2019s time up over every tool', () => {
      const w = window('n', [['claude_work', 6, 20], ['chatgpt', 6, 10]]);
      const job = { department: 'HR', task_type: 'template_population', prompts: 12, people: 3, sessions: 12, prompts_with_skill: 0, sessions_with_skill: 0 };
      expect(standardJobs([job], w.times, keep)[0].measuredHours).toBeCloseTo(3);
    });
  });

  it('never counts No department as a team a way of working could go to', () => {
    const confirmed = [{ id: 7, title: 'Contract triage', confirmed_at: NOW - DAY, task_type: 'analysis', department: 'Legal' }];
    const rows = [
      row('a', 'Legal', 'analysis', 2, 's1'),
      row('b', 'Finance', 'analysis', 2, 's2'),
      row('c', '', 'analysis', 2, 's3'),
      row('d', '', 'analysis', 2, 's4'),
    ];
    const [r] = rolloutsFrom(confirmed, promptRows(rows));
    expect(r).toMatchObject({ department: 'Legal', teams: 1, people: 1, teamsWithOne: 1 });
    // Only people with no department doing it: no rollout.
    expect(rolloutsFrom(confirmed, promptRows([rows[0], rows[2], rows[3]]))).toHaveLength(0);
  });

  it('reads out of hours in the organisation\'s timezone, weekends included', () => {
    // Tuesday 14 November 2023: 18:30 and 19:30 in London (GMT), and a Saturday afternoon.
    const tue = Date.UTC(2023, 10, 14) / 1000;
    expect(outOfHours(tue + 18.5 * 3600, 'Europe/London')).toBe(false);
    expect(outOfHours(tue + 19.5 * 3600, 'Europe/London')).toBe(true);
    expect(outOfHours(tue + 6.5 * 3600, 'Europe/London')).toBe(true);
    expect(outOfHours(tue + 4 * DAY + 14 * 3600, 'Europe/London')).toBe(true);
    // 18:30 in London is 13:30 in New York: working hours there.
    expect(outOfHours(tue + 23.5 * 3600, 'America/New_York')).toBe(false);
  });

  it('finds a team doing far more of its work out of hours than the organisation, as a count', () => {
    const tue = Date.UTC(2023, 10, 14) / 1000;
    const rows: OnePrompt[] = [];
    // Sales: 5 people, 60 prompts, 30 of them at 9pm. Finance: 5 people, 100 prompts, all at 11am.
    for (let i = 0; i < 60; i++) rows.push(row(`s${i % 5}`, 'Sales', 'analysis', 2, `s${i}`, tue + (i < 30 ? 21 : 11) * 3600));
    for (let i = 0; i < 100; i++) rows.push(row(`f${i % 5}`, 'Finance', 'analysis', 2, `f${i}`, tue + 11 * 3600));
    const found = evenings(hoursRows(rows, 'Europe/London'), 'Europe/London');
    expect(found.map(e => e.department)).toEqual(['Sales']);
    expect(found[0]).toMatchObject({ people: 5, peopleOutOfHours: 5, share: 0.5 });
    expect(found[0].orgShare).toBeCloseTo(30 / 160);
    const card = eveningsCard(found[0], undefined, NOW);
    expect(card.headline).toBe('Look at the workload in Sales.');
    expect(card.body[0]).toBe('50% of the AI work in Sales in the last 30 days was in the evening or at the weekend, against 19% across the organisation.');
    expect(card.caption).toMatch(/never about one person/);
    // Too few people in a team: no card, so nobody can be picked out.
    expect(evenings(hoursRows(rows.filter(r => r.department !== 'Sales' || ['s0', 's1'].includes(r.user_id)), 'Europe/London'), 'Europe/London')).toHaveLength(0);
  });
});

describe('the page', () => {
  const decision = (card: string, department: string, over: Partial<DecisionRecord> = {}): DecisionRecord => ({
    card, department, recommended: 'go', chosen: 'go', headline: 'h', note: null, decidedBy: 'lead@example.com',
    decidedAt: NOW - 35 * DAY, lookAgainAt: NOW - 5 * DAY,
    figures: { measure: { label: 'People who have hardly used it', value: 9, unit: '', lowerIsBetter: true } }, ...over,
  });

  it('keeps only Work Pulse decisions, without their prefix', () => {
    const all = [decision(`${DECISION_PREFIX}rarely_used`, EVERYONE), decision('rarely_used', EVERYONE)];
    expect(workDecisions(all).map(d => d.card)).toEqual(['rarely_used']);
  });

  it('lists found cards biggest first, at most five, and never drops a decided one', () => {
    const finds = {
      jobs: [],
      waves: [],
      rarelyUsed: { page: 'work' as const, vendor: 'all' as const, people: 4, claudeSeats: 4, costAMonth: null, days: 90 },
      keyPeople: Array.from({ length: 7 }, (_, i) => ({ department: `T${i}`, people: 10 + i, holders: 1, share: 0.7, soloKinds: 0 })),
      rollouts: [],
      timeFreed: [],
      evenings: [],
    };
    const saved = decision('rarely_used', EVERYONE, {
      figures: { measure: { label: 'People who have hardly used it', value: 9, unit: '', lowerIsBetter: true, basis: HARDLY_USED_BASIS } },
    });
    const page = buildSoWhat({ groups: [], decisions: [saved], asked: null, finds, nowS: NOW });
    expect(page.cards.filter(c => !c.decided)).toHaveLength(MAX_FOUND);
    expect(page.cards.filter(c => !c.decided).map(c => c.touches)).toEqual([16, 15, 14, 13, 12]);
    // The decided card, due its follow-up, comes back first even though it touches the fewest.
    expect(page.cards[0].kind).toBe('rarely_used');
    expect(page.cards[0].decided?.followUp?.sentence).toMatch(/gone from 9 to 4, which is the way this card aimed for/);
    // A count saved the older way is never compared with this one.
    const older = buildSoWhat({ groups: [], decisions: [decision('rarely_used', EVERYONE)], asked: null, finds, nowS: NOW });
    expect(older.cards[0].decided?.followUp?.sentence).toMatch(/cannot be compared/);
  });

  it('answers only the question that was asked', () => {
    const g = team();
    const page = buildSoWhat({ groups: [g], decisions: [], asked: { department: 'Finance', question: 'backfill', hires: 1 }, nowS: NOW });
    expect(page.cards.map(c => c.kind)).toEqual(['backfill']);
  });
});

it('says one minute, not one minutes, in a follow-up', () => {
  const m = (value: number) => ({ label: 'The time', value, unit: ' minutes', lowerIsBetter: true });
  expect(measureSentence(m(5), m(1))).toContain('from 5 minutes to 1 minute, which');
  expect(measureSentence(m(1), m(1.02))).toContain('1 minute then, 1 minute now.');
});
