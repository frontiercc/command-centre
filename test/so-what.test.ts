// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * So what: the two-group comparison, what each card recommends, and the follow-up. Pure functions,
 * so no database.
 */
import { describe, it, expect } from 'vitest';
import { groupFor, groupsFrom, MIN_GROUP, type OutputGroups } from '@/lib/pulse/code/output-groups';
import {
  hireCard, backfillCard, buildSoWhat, followUpSentence, refusalFor,
  standardJobCard, expandCard, rarelyUsedCard, keyPeopleCard, measureSentence, type CardFigures,
} from '@/lib/pulse/code/so-what';
import type { HardlyUsed } from '@/lib/pulse/hardly-used';
import type { DecisionRecord } from '@/lib/pulse/code/decision-log';

const hardly = (over: Partial<HardlyUsed>): HardlyUsed => ({ page: 'code', vendor: 'claude', people: 150, claudeSeats: 150, costAMonth: null, days: 90, ...over });

const NOW = 1_700_000_000;
const DAY = 86400;

type Person = Parameters<typeof groupsFrom>[1][number];
const person = (group: 'deep' | 'shallow' | 'hardly', commits: number): Person =>
  ({ userId: `u${Math.random()}`, department: 'Engineering', group, commits });

/** A team where the first group ships twice as much as the second. */
function team(over: { deep?: number; shallow?: number; deepEach?: number; shallowEach?: number; hardly?: number } = {}): OutputGroups {
  const { deep = 4, shallow = 6, deepEach = 20, shallowEach = 10, hardly = 0 } = over;
  return groupsFrom('Engineering', [
    ...Array.from({ length: deep }, () => person('deep', deepEach)),
    ...Array.from({ length: shallow }, () => person('shallow', shallowEach)),
    ...Array.from({ length: hardly }, () => person('hardly', 0)),
  ]);
}

describe('who goes in which group', () => {
  it('leaves someone who hardly uses it out of both', () => {
    expect(groupFor(1, 1)).toBe('hardly');
    expect(groupFor(0, 0)).toBe('hardly');
  });

  it('needs more than half a person\'s sessions to be multi-step', () => {
    expect(groupFor(10, 6)).toBe('deep');
    expect(groupFor(10, 5)).toBe('shallow');
    expect(groupFor(10, 0)).toBe('shallow');
  });
});

describe('See the work behind this', () => {
  it('opens the team it is about, and gives no link where no page shows that work', () => {
    expect(hireCard(team(), 1, undefined, NOW).link).toBe('/pulse/code/dept?dept=Engineering');
    expect(backfillCard(team(), undefined, NOW).link).toBe('/pulse/code/dept?dept=Engineering');
    expect(keyPeopleCard({ department: 'R&D', people: 10, holders: 2, share: 0.72 }, undefined, NOW).link).toBe('/pulse/code/coaching?department=R%26D');
    expect(rarelyUsedCard(hardly({ people: 5 }), undefined, NOW).link).toBeNull();
    expect(expandCard([{ month: '2023-10', people: 6, reached: 4, weeksToHalf: 3 }], undefined, NOW)!.link).toBeNull();
    expect(standardJobCard({
      workType: 'debugging', label: 'Debugging', people: 8, deepPeople: 4, shallowPeople: 4, deepMinutes: 10, shallowMinutes: 20, hoursAMonth: 5, compared: ['claude_code'], onlyIn: null, shallowByTool: {}, shallowOverall: 20,
    } as Parameters<typeof standardJobCard>[0], undefined, NOW).link).toBeNull();
  });
});

describe('the comparison', () => {
  it('prices the gap as people working the first group\'s way', () => {
    const g = team();
    expect(g.deep.perPerson).toBe(20);
    expect(g.shallow.perPerson).toBe(10);
    expect(g.gapPerPerson).toBe(10);
    // Six people, ten commits each behind, against twenty each: three people's worth.
    expect(g.peopleWorth).toBe(3);
    expect(g.verdict).toBe('ok');
  });

  it('counts nobody who hardly uses it, and counts everyone else whether or not they committed', () => {
    const g = groupsFrom('Engineering', [
      ...Array.from({ length: 4 }, () => person('deep', 20)),
      ...Array.from({ length: 6 }, () => person('shallow', 10)),
      ...Array.from({ length: 3 }, () => person('shallow', 0)),
      ...Array.from({ length: 2 }, () => person('hardly', 0)),
    ]);
    expect(g.hardly).toBe(2);
    expect(g.shallow.people).toBe(9);
    expect(g.dots).toHaveLength(13);
  });

  it('refuses rather than guesses when a group is too small', () => {
    const g = team({ deep: MIN_GROUP - 1 });
    expect(g.verdict).toBe('too_few');
    expect(g.peopleWorth).toBeNull();
    expect(refusalFor(g)).toContain('Too few people to compare');
  });

  it('refuses when nobody in the team made any commits, pull requests or accepted edits', () => {
    const g = groupsFrom('Engineering', [
      ...Array.from({ length: 4 }, () => person('deep', 0)),
      ...Array.from({ length: 4 }, () => person('shallow', 0)),
    ]);
    expect(g.verdict).toBe('no_output');
    expect(refusalFor(g)).toContain('There is nothing to compare');
  });

  it('prices nothing when the second group already ships as much', () => {
    const g = team({ deepEach: 10, shallowEach: 12 });
    expect(g.peopleWorth).toBeNull();
  });
});

describe('the hiring card', () => {
  it('holds the hires when the gap covers them, and prices it', () => {
    const c = hireCard(team(), 3, undefined, NOW);
    expect(c.headline).toBe('Engineering asked for 3 hires. Coach the 6 first.');
    expect(c.body.join(' ')).toContain('The 4 who mostly do Delegated work or Frontier delegation each make 20 commits.');
    expect(c.body.join(' ')).toContain('The other 6, who mostly do Single-step / conversational, each make 10 commits.');
    expect(c.body.join(' ')).toContain('the team would get as much done as 3 more people');
    expect(c.buttons.hold).toBe('Coach first');
    expect(c.recommended).toBe('hold');
    expect(c.buttons).toEqual({ hold: 'Coach first', go: 'Hire anyway' });
  });

  it('recommends nothing when there is no gap to close: it cannot see how much work there is', () => {
    const c = hireCard(team({ deepEach: 10, shallowEach: 12 }), 2, undefined, NOW);
    expect(c.headline).toBe('Engineering asked for 2 hires. There is no gap to coach.');
    expect(c.body).toContain('This page cannot see whether the team has too much work.');
    expect(c.recommended).toBe('none');
    expect(c.buttons).toEqual({ go: 'Approve the hires', hold: 'Hold' });
  });

  it('is honest when the gap covers only part of the request', () => {
    // Six behind by ten each, against twenty each, is three people against five asked for.
    const c = hireCard(team(), 5, undefined, NOW);
    expect(c.headline).toBe('Engineering asked for 5 hires. Coach the 6 first.');
    expect(c.body.join(' ')).toContain('short of the 5 asked for');
    expect(c.body).toContain('This page cannot see whether the team has too much work.');
    expect(c.recommended).toBe('hold');
  });

  it('answers nothing, and offers no decision, when the team cannot be read', () => {
    const c = hireCard(team({ deep: 1 }), 3, undefined, NOW);
    expect(c.refusal).toContain('Too few people to compare');
    expect(c.body.join(' ')).toContain('Too few people to compare');
  });

  it('says how many people used it too little to include, and where commits come from', () => {
    const c = hireCard(team({ hardly: 2 }), 3, undefined, NOW);
    expect(c.cannotSee).toBe('2 people used it too little to include.');
    expect(c.caption).toContain('Commits come from GitHub');
  });
});

describe('the three counts', () => {
  const withOutput = (deep: [number, number, number], shallow: [number, number, number]) => groupsFrom('Engineering', [
    ...Array.from({ length: 4 }, () => ({ ...person('deep', deep[0]), prs: deep[1], edits: deep[2] })),
    ...Array.from({ length: 6 }, () => ({ ...person('shallow', shallow[0]), prs: shallow[1], edits: shallow[2] })),
  ]);

  it('prices the gap from the count that shows the least of it', () => {
    // Commits say three people's worth, pull requests 1.5, edits two: the smallest is used.
    const g = withOutput([20, 4, 30], [10, 3, 20]);
    expect(g.peopleWorth).toBe(1.5);
    expect(g.deep.prsPerPerson).toBe(4);
    expect(g.shallow.editsPerPerson).toBe(20);
  });

  it('prices nothing when any count shows no gap', () => {
    const g = withOutput([20, 3, 30], [10, 3, 20]);
    expect(g.peopleWorth).toBeNull();
  });

  it('leaves out a count with no output at all', () => {
    const g = withOutput([20, 0, 0], [10, 0, 0]);
    expect(g.peopleWorth).toBe(3);
  });

  it('says what each group produces, per person', () => {
    const c = hireCard(withOutput([20, 4, 30], [10, 3, 20]), 1, undefined, NOW);
    expect(c.body.join(' ')).toContain('The 4 who mostly do Delegated work or Frontier delegation each make 20 commits, 4 pull requests and 30 accepted edits.');
    expect(c.body.join(' ')).toContain('The other 6, who mostly do Single-step / conversational, each make 10 commits, 3 pull requests and 20 accepted edits.');
  });
});

describe('the backfill card', () => {
  it('says do not replace when closing the gap covers the person who left', () => {
    const c = backfillCard(team(), undefined, NOW);
    expect(c.headline).toBe('Someone has left Engineering. Coach the 6 before replacing them.');
    expect(c.recommended).toBe('hold');
  });

  it('recommends nothing when closing the gap would not make it up', () => {
    const c = backfillCard(team({ deepEach: 10, shallowEach: 12 }), undefined, NOW);
    expect(c.headline).toBe('Someone has left Engineering. There is no gap to coach.');
    expect(c.recommended).toBe('none');
    expect(c.buttons).toEqual({ go: 'Replace them', hold: 'Hold' });
    const small = backfillCard(team({ deep: 4, shallow: 3, deepEach: 11, shallowEach: 10 }), undefined, NOW);
    expect(small.headline).toBe('Someone has left Engineering. Coaching the others would not cover the work.');
    expect(small.recommended).toBe('none');
  });
});

describe('a decision saved while the page still said Approve', () => {
  it('keeps what it recommended then, whatever the card says now', () => {
    const g = team({ deepEach: 10, shallowEach: 12 });
    const saved = { card: 'hire', department: 'Engineering', recommended: 'go', chosen: 'hold', headline: 'x', note: null, decidedBy: 'a', decidedAt: NOW - DAY, lookAgainAt: NOW + DAY, figures: {} } as unknown as DecisionRecord;
    const c = hireCard(g, 2, saved, NOW);
    expect(c.recommended).toBe('none');
    expect(c.decided).toMatchObject({ recommended: 'go', chosen: 'hold' });
    // The team has a gap now, or has lost it since: the words stay the ones chosen from that day.
    expect(hireCard(team(), 2, saved, NOW).buttons).toEqual({ go: 'Approve the hires', hold: 'Hold' });
    expect(hireCard(g, 2, { ...saved, recommended: 'hold' }, NOW).buttons.hold).toBe('Coach first');
    expect(backfillCard(g, { ...saved, recommended: 'hold' }, NOW).buttons).toEqual({ hold: 'Coach first', go: 'Replace anyway' });
    expect(backfillCard(team(), saved, NOW).buttons).toEqual({ go: 'Replace them', hold: 'Hold' });
  });
});

describe('a decided card', () => {
  const decision = (over: Partial<DecisionRecord> = {}): DecisionRecord => ({
    card: 'hire',
    department: 'Engineering',
    recommended: 'hold',
    chosen: 'hold',
    headline: 'Hold the 3 hires. Close the gap first.',
    figures: { deepPeople: 4, shallowPeople: 6, deepPerPerson: 20, shallowPerPerson: 10, peopleWorth: 3, commits: 140 } as unknown as Record<string, unknown>,
    note: null,
    decidedBy: 'lead@example.test',
    decidedAt: NOW - 40 * DAY,
    lookAgainAt: NOW - 10 * DAY,
    ...over,
  });

  it('holds the follow-up back until the look-again date', () => {
    const c = hireCard(team(), 3, decision({ decidedAt: NOW - 2 * DAY, lookAgainAt: NOW + 28 * DAY }), NOW);
    expect(c.decided!.followUp).toBeNull();
    expect(c.decided!.by).toBe('lead@example.test');
  });

  it('compares the figures as they stood with the figures now', () => {
    const c = hireCard(team({ deep: 7, shallow: 3 }), 3, decision(), NOW);
    expect(c.decided!.followUp!.sentence).toContain('Since then, 7 of 10 mostly do Delegated work or Frontier delegation. It was 4 of 10 when you decided.');
  });

  it('answers only the question that was asked', () => {
    const page = buildSoWhat({
      groups: [team()],
      decisions: [],
      asked: { department: 'Engineering', question: 'hire', hires: 3 },
      nowS: NOW,
    });
    expect(page.cards.map(c => c.kind)).toEqual(['hire']);
  });

  it('shows the asked card once it has been decided', () => {
    const page = buildSoWhat({
      groups: [team()],
      decisions: [decision({ card: 'backfill' })],
      asked: { department: 'Engineering', question: 'backfill', hires: 3 },
      nowS: NOW,
    });
    expect(page.cards[0].kind).toBe('backfill');
  });
});

describe('the follow-up sentence', () => {
  const figures = (over: Partial<CardFigures> = {}): CardFigures =>
    ({ deepPeople: 4, shallowPeople: 6, deepPerPerson: 20, shallowPerPerson: 10, peopleWorth: 3, commits: 140, ...over });

  it('says plainly when nobody has moved', () => {
    const s = followUpSentence(figures(), figures());
    expect(s).toContain('4 of 10 mostly do Delegated work or Frontier delegation, the same as then.');
    expect(s).toContain('ships the same as it did then');
  });

  it('never claims the decision caused the change', () => {
    const s = followUpSentence(figures(), figures({ deepPeople: 7, shallowPeople: 3, commits: 178 }));
    expect(s.toLowerCase()).toContain('since then');
    expect(s).not.toContain('because');
    expect(s).toContain('ships 38 more commits');
  });

  it('says when there is no gap left and the question should be asked again', () => {
    const s = followUpSentence(figures(), figures({ peopleWorth: 0 }));
    expect(s).toContain('There is no gap left to close. Ask again.');
  });
});

describe('the cards the page finds on its own', () => {
  const job = {
    workType: 'feature', label: 'New functionality', people: 40, deepPeople: 12, deepMinutes: 40,
    shallowPeople: 28, shallowSessions: 200, shallowMinutes: 180, hoursAMonth: 466.7, compared: ['claude_code'], onlyIn: null, shallowByTool: { claude_code: { sessions: 200, minutes: 36000 } }, shallowOverall: 180,
  };
  const wave = { month: '2026-09', people: 400, reached: 220, weeksToHalf: 9 };

  it('prices a standard job in hours a month, from measured time on both sides', () => {
    const c = standardJobCard(job, undefined, NOW);
    expect(c.headline).toBe('Make new functionality a standard skill.');
    expect(c.body.join(' ')).toContain('The 12 who mostly do Delegated work or Frontier delegation spend 40 minutes on it');
    expect(c.body.join(' ')).toContain('The other 28 spend 3 hours');
    expect(c.body.join(' ')).toContain('frees about 467 hours a month');
    // Everyone doing this coding work, in any department: people, not engineers.
    expect(c.body.join(' ')).toContain('40 people do this work.');
    expect(c.body.join(' ')).not.toContain('engineer');
    expect(c.caption).toContain('Measured time in the tool');
    expect(c.buttons).toEqual({ go: "We'll do this", hold: 'Not now' });
  });

  it('says expand when the last wave got there quickly, and hold when it did not', () => {
    expect(expandCard([wave], undefined, NOW)!.headline).toBe('Give AI coding to the next wave of people.');
    expect(expandCard([{ ...wave, weeksToHalf: 20 }], undefined, NOW)!.headline).toContain('Hold the next wave');
  });

  it('never says a wave took nought weeks', () => {
    const c = expandCard([{ ...wave, weeksToHalf: 0.3 }], undefined, NOW)!;
    expect(c.body.join(' ')).toContain('took under a week');
    expect(c.body.join(' ')).not.toContain('0 weeks');
  });

  it('offers no expand card when no wave ever got half of itself there', () => {
    expect(expandCard([{ ...wave, weeksToHalf: null }], undefined, NOW)).toBeNull();
  });

  it('never shows a cost for people who hardly use it unless a seat price is set', () => {
    const without = rarelyUsedCard(hardly({}), undefined, NOW);
    expect(without.body.join(' ')).toContain('no seat price is set');
    const withPrice = rarelyUsedCard(hardly({ costAMonth: 6000 }), undefined, NOW);
    expect(withPrice.body.join(' ')).toContain('an estimated $6,000 a month');
    // Nobody among them uses Claude: no Claude seat is mentioned, priced or not.
    const noClaude = rarelyUsedCard(hardly({ vendor: 'openai', claudeSeats: 0 }), undefined, NOW);
    expect(noClaude.body.join(' ')).not.toContain('seat');
    expect(noClaude.headline).toContain('ChatGPT or Codex');
  });

  it('says which tool they tried, and that every product was counted', () => {
    const c = rarelyUsedCard(hardly({ vendor: 'all', people: 1, claudeSeats: 1 }), undefined, NOW);
    expect(c.headline).toBe('Decide what to do about 1 person who has hardly used any AI tool.');
    expect(c.body[0]).toBe('1 person has used a coding tool at some point, and had fewer than two sessions in any AI tool in the last 90 days.');
  });

  it('never compares a count made the older way with this one', () => {
    const old: DecisionRecord = { chosen: 'go', recommended: 'go', decidedBy: 'a', decidedAt: NOW - 40 * DAY, note: null, lookAgainAt: NOW - DAY,
      figures: { measure: { label: 'x', value: 40, unit: '', lowerIsBetter: true } } } as unknown as DecisionRecord;
    expect(rarelyUsedCard(hardly({}), old, NOW).decided?.followUp?.sentence).toContain('cannot be compared');
    const fresh = { ...old, figures: { measure: rarelyUsedCard(hardly({ people: 300 }), undefined, NOW).measure } } as unknown as DecisionRecord;
    expect(rarelyUsedCard(hardly({}), fresh, NOW).decided?.followUp?.sentence).toContain('from 300 to 150');
  });

  it('names no one on the key-person card', () => {
    const c = keyPeopleCard({ department: 'Engineering', people: 10, holders: 2, share: 0.72 }, undefined, NOW);
    expect(c.headline).toBe('Spread what two people in Engineering know.');
    expect(c.body.join(' ')).toContain('72% of the Delegated work or Frontier delegation done by the 10 people in Engineering who use Claude Code');
    expect(c.caption).toBe('Counted from sessions over the last 30 days.');
  });

  it('shows at most five found cards, under whatever was asked', () => {
    const page = buildSoWhat({
      groups: [team()],
      decisions: [],
      asked: { department: 'Engineering', question: 'hire', hires: 3 },
      finds: {
        jobs: [job, { ...job, workType: 'bugfix', label: 'Fixing defects' }, { ...job, workType: 'refactor', label: 'Restructuring code' }],
        waves: [wave],
        rarelyUsed: hardly({}),
        keyPeople: [{ department: 'Engineering', people: 10, holders: 1, share: 0.8 }],
      },
      nowS: NOW,
    });
    expect(page.cards[0].kind).toBe('hire');
    expect(page.cards.length).toBe(6);
    // Each standard job is its own decision, so they do not collapse into one another.
    expect(page.cards.filter(c => c.kind === 'standard_job').map(c => c.cardId))
      .toEqual(['standard_job:feature', 'standard_job:bugfix', 'standard_job:refactor']);
  });
});

describe('a decided found card keeps its follow-up', () => {
  const job = {
    workType: 'feature', label: 'New functionality', people: 40, deepPeople: 12, deepMinutes: 40,
    shallowPeople: 28, shallowSessions: 200, shallowMinutes: 180, hoursAMonth: 466.7, compared: ['claude_code'], onlyIn: null, shallowByTool: { claude_code: { sessions: 200, minutes: 36000 } }, shallowOverall: 180,
  };
  const decided = (card: string, department = 'Everyone'): DecisionRecord => ({
    card, department, recommended: 'go', chosen: 'go', headline: 'x',
    figures: { measure: { label: 'The time the slower side spends on it', value: 200, unit: ' minutes', lowerIsBetter: true } } as unknown as Record<string, unknown>,
    note: null, decidedBy: 'lead@example.test', decidedAt: NOW - 40 * DAY, lookAgainAt: NOW - 10 * DAY,
  });

  it('never drops a decided card to keep to five', () => {
    const jobs = ['a', 'b', 'c', 'd', 'e', 'f'].map(w => ({ ...job, workType: w, label: w }));
    const page = buildSoWhat({
      groups: [team()],
      decisions: [decided('standard_job:f')],
      asked: null,
      finds: { jobs, waves: [], rarelyUsed: null, keyPeople: [] },
      nowS: NOW,
    });
    // Five undecided cards, plus the decided one that came sixth, back at the top for its follow-up.
    expect(page.cards.length).toBe(6);
    expect(page.cards[0].cardId).toBe('standard_job:f');
    expect(page.cards[0].decided?.followUp?.sentence).toContain('Since then');
  });

  it('still reads a decided job and team after they stop meeting the rule', async () => {
    const { standardJobs, keyPeople } = await import('@/lib/pulse/code/so-what-finds');
    // Too few sessions on each side to be a find on its own.
    const rows = [
      { user_id: 'a', department: 'Eng', tool: 'claude_code' as const, work_type: 'feature', tier: 3, sessions: 1, timed: 1, active_secs: 600 },
      { user_id: 'b', department: 'Eng', tool: 'claude_code' as const, work_type: 'feature', tier: 1, sessions: 1, timed: 1, active_secs: 1800 },
    ];
    const deep = new Set(['a']);
    expect(standardJobs(rows, deep, new Map())).toHaveLength(0);
    const kept = standardJobs(rows, deep, new Map(), card => card === 'standard_job:feature');
    expect(kept.map(j => j.workType)).toEqual(['feature']);
    // A team whose top-tier work is spread out is not a key-person find, unless it was decided.
    const teamRows = ['a', 'b', 'c', 'd', 'e'].map(u => ({ user_id: u, department: 'Eng', tool: 'claude_code' as const, work_type: 'feature', tier: 3, sessions: 1, timed: 1, active_secs: 60 }));
    expect(keyPeople(teamRows)).toHaveLength(0);
    expect(keyPeople(teamRows, (card, d) => card === 'key_people' && d === 'Eng')[0]).toMatchObject({ department: 'Eng', holders: 2 });
  });
});

describe('a standard job, tool by tool', () => {
  const deep = new Set(['d1', 'd2', 'd3']);
  // Three people a side; [sessions each, minutes a session].
  const use = (tool: 'claude_code' | 'codex', side: 'd' | 's', sessions: number, minutes: number) =>
    [1, 2, 3].map(i => ({ user_id: `${side}${i}`, department: 'Eng', tool, work_type: 'feature', tier: side === 'd' ? 3 : 1, sessions, timed: sessions, active_secs: sessions * minutes * 60 }));
  const jobs = async (rows: ReturnType<typeof use>, kept?: () => boolean) =>
    (await import('@/lib/pulse/code/so-what-finds')).standardJobs(rows, deep, new Map(), kept);

  it('never reads a gap between the tools as a gap between ways of working', async () => {
    // Each tool takes both groups the same time; the first group just uses the quicker tool more.
    expect(await jobs([...use('claude_code', 'd', 4, 60), ...use('codex', 'd', 40, 10), ...use('claude_code', 's', 40, 60), ...use('codex', 's', 4, 10)])).toEqual([]);
    // Nor when the groups share no tool at all.
    const apart = [...use('codex', 'd', 10, 10), ...use('claude_code', 's', 10, 60)];
    expect(await jobs(apart)).toEqual([]);
    const [kept] = await jobs(apart, () => true);
    expect(standardJobCard(kept, undefined, NOW).body[0]).toBe('6 people do this work. The two groups did not use the same tool for it, so their times cannot be compared.');
  });
  it('adds up the hours each tool would free', async () => {
    const [j] = await jobs([...use('claude_code', 'd', 4, 30), ...use('codex', 'd', 4, 5), ...use('claude_code', 's', 5, 60), ...use('codex', 's', 10, 10)]);
    expect(j.hoursAMonth).toBeCloseTo((15 * 30 + 30 * 5) / 60);
    expect(j).toMatchObject({ compared: ['claude_code', 'codex'], onlyIn: null, people: 6 });
    expect(standardJobCard(j, undefined, NOW).caption).toContain('Each tool is compared with itself.');
  });
  it('names the tool when only one can be compared', async () => {
    const [j] = await jobs([...use('claude_code', 'd', 4, 30), ...use('claude_code', 's', 4, 60), ...use('codex', 's', 1, 5)]);
    expect(standardJobCard(j, undefined, NOW).body[0]).toBe('6 people do this work in Claude Code. The 3 who mostly do Delegated work or Frontier delegation spend 30 minutes on it. The other 3 spend 60 minutes.');
  });
  it('never follows a decision up from too few sessions or people', async () => {
    const saved = { label: 'x', value: 30, unit: ' minutes', lowerIsBetter: true, byTool: { claude_code: { sessions: 30, minutes: 900 } } };
    const said = async (rows: ReturnType<typeof use>, m: unknown) =>
      standardJobCard((await jobs(rows, () => true))[0], { chosen: 'go', recommended: 'go', decidedBy: 'a', decidedAt: 1, note: null, lookAgainAt: NOW - 1, figures: { measure: m } } as never, NOW).decided!.followUp!.sentence;
    const none = 'No one tool was used enough for it both then and now to compare.';
    const one = [...use('claude_code', 'd', 4, 30), use('claude_code', 's', 1, 3)[0]];
    expect(await said(one, saved)).toBe(none);
    // The same for a decision saved before the tools were kept.
    expect(await said(one, { ...saved, byTool: undefined })).toBe(none);
    // Ten sessions from two people is still too few people.
    expect(await said([...use('claude_code', 'd', 4, 30), ...use('claude_code', 's', 8, 3).slice(0, 2)], saved)).toBe(none);
    expect(await said([...use('claude_code', 'd', 4, 30), ...use('claude_code', 's', 4, 15)], saved)).toContain('from 30 minutes to 15 minutes');
  });
  it('reads properly on a decided card with one person a side, and frees nothing when the first group is slower', async () => {
    const body = async (deepMins: number, otherMins: number) =>
      standardJobCard((await jobs([use('codex', 'd', 1, deepMins)[0], use('codex', 's', 1, otherMins)[0]], () => true))[0], undefined, NOW).body;
    expect(await body(5, 1)).toEqual([
      '2 people do this work. The one person who mostly does Delegated work or Frontier delegation spends 5 minutes on it. The other person spends 1 minute.',
      'Moving the rest across would not free any time now.',
    ]);
    expect((await body(5, 5))[1]).toBe('Moving the rest across would not free any time now.');
    expect((await body(1, 5))[1]).toBe('Moving them across frees under an hour a month.');
  });
  it('follows a decision up in the tools it was made on', async () => {
    const [then] = await jobs([...use('claude_code', 'd', 4, 30), ...use('claude_code', 's', 4, 60)]);
    const measure = JSON.parse(JSON.stringify(standardJobCard(then, undefined, NOW).measure));
    const [now] = await jobs([...use('claude_code', 'd', 4, 30), ...use('claude_code', 's', 4, 60), ...use('codex', 's', 40, 5)]);
    const decided = (m: unknown) => standardJobCard(now, { chosen: 'go', recommended: 'go', decidedBy: 'a', decidedAt: 1, note: null, lookAgainAt: NOW - 1, figures: { measure: m } } as never, NOW).decided!.followUp!.sentence;
    expect(decided(measure)).toContain('is about where it was: 60 minutes then, 60 minutes now');
    // Saved before the tools were kept: the average over both, as it was saved.
    expect(decided({ ...measure, byTool: undefined })).toContain('from 60 minutes to 10 minutes');
  });
});

describe('the wave card names the right wave', () => {
  it('says "latest wave to get there" when the newest wave is not halfway yet', () => {
    const c = expandCard([
      { month: '2026-10', people: 8, reached: 2, weeksToHalf: null },
      { month: '2026-09', people: 20, reached: 15, weeksToHalf: 3 },
    ], undefined, NOW)!;
    expect(c.body[0]).toBe('Your latest wave to get there, of 20, took 3 weeks for half of them to start doing Delegated work or Frontier delegation.');
  });

  it('never calls two waves that both took under a week longer', () => {
    const c = expandCard([
      { month: '2026-10', people: 8, reached: 6, weeksToHalf: 0.6 },
      { month: '2026-09', people: 20, reached: 15, weeksToHalf: 0.3 },
    ], undefined, NOW)!;
    expect(c.body.join(' ')).toContain('holding or improving');
  });

  it('says "All 15" when the whole wave got there', () => {
    const c = expandCard([{ month: '2026-10', people: 15, reached: 15, weeksToHalf: 0.5 }], undefined, NOW)!;
    expect(c.body[1]).toBe('All 15 have got there so far.');
  });

  it('agrees its verb with one person in the follow-up', () => {
    const f = { deepPeople: 4, shallowPeople: 6, deepPerPerson: 20, shallowPerPerson: 10, peopleWorth: 3, commits: 140 };
    expect(followUpSentence(f, { ...f, deepPeople: 1, shallowPeople: 9 })).toContain('Since then, 1 of 10 mostly does Delegated work or Frontier delegation.');
  });
});

describe('the follow-up on the wave card', () => {
  it('words weeks plainly and uses the current label, whatever label was saved', () => {
    const then = { label: 'Weeks for half a wave to get there', value: 6.8, unit: ' weeks', lowerIsBetter: true };
    const now = { ...then, label: 'The time for half a wave to get there', value: 0.4 };
    expect(measureSentence(then, now)).toBe('Since then, the time for half a wave to get there has gone from 6.8 weeks to under a week, which is the way this card aimed for.');
  });
});

describe('the follow-up on a found card', () => {
  const measure = { label: 'The time the slower side spends on it', value: 180, unit: ' minutes', lowerIsBetter: true };

  it('says which way the figure went, and never that the decision caused it', () => {
    const s = measureSentence(measure, { ...measure, value: 120 });
    expect(s).toContain('Since then');
    expect(s).toContain('from 180 minutes to 120 minutes');
    expect(s).toContain('the way this card aimed for');
    expect(s).not.toContain('because');
  });

  it('calls a rise the wrong way where lower is better', () => {
    expect(measureSentence(measure, { ...measure, value: 240 })).toContain('the opposite of what this card aimed for');
  });

  it('says plainly when nothing moved', () => {
    expect(measureSentence(measure, { ...measure, value: 182 })).toContain('about where it was');
  });
});

describe('the refusal reads properly', () => {
  it('agrees its verbs when only one person is in a group', () => {
    const g = team({ deep: 1 });
    expect(refusalFor(g)).toContain('1 person mostly does Delegated work or Frontier delegation');
    expect(refusalFor(g)).not.toContain('person do mostly');
  });

  it('agrees them in the plural too', () => {
    expect(refusalFor(team({ deep: 2 }))).toContain('2 people mostly do Delegated work or Frontier delegation');
    expect(refusalFor(team({ shallow: 1 }))).toContain('1 person mostly does Single-step / conversational');
  });
});

it('says one minute, not one minutes, in a follow-up', () => {
  const m = (value: number) => ({ label: 'The time', value, unit: ' minutes', lowerIsBetter: true });
  expect(measureSentence(m(5), m(1))).toContain('from 5 minutes to 1 minute, which');
  expect(measureSentence(m(1), m(1.02))).toContain('1 minute then, 1 minute now.');
});

describe('a gap too small to read as anybody', () => {
  const output = (perPerson: number) => ({ people: 5, perPerson, commits: perPerson * 5, prs: 0, edits: 0, prsPerPerson: 0, editsPerPerson: 0 });
  const g = { department: 'Legal', people: 10, hardly: 0, peopleWorth: 0.03, deep: output(10), shallow: output(9.9) } as unknown as Parameters<typeof hireCard>[0];
  it('is said to be no gap, never "0 more people"', () => {
    for (const c of [hireCard(g, 2, undefined, 1_700_000_000), backfillCard(g, undefined, 1_700_000_000)]) {
      expect(c.body.join(' ')).toContain('get hardly any more done than the other 5. Coaching the others would not close a gap here.');
      expect(c.body.join(' ')).not.toContain('more people');
      expect(c.headline).toContain('There is no gap to coach.');
      expect(c.recommended).toBe('none');
    }
  });
});
