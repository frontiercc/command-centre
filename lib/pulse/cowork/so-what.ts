// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * So What (Work Pulse, admin and manager): what a leader could act on, read from their own
 * people. Every other page says what happened. This one says do this, get that, and it can say no.
 * It mirrors Developer Pulse's So What (lib/pulse/code/so-what.ts): the same card, in the same
 * three states, recorded in the same decision log.
 *
 * The answer: a recommendation where the figures support one, a picture, and two buttons. Decided:
 * what was chosen, with every figure as it stood that day. The follow-up, LOOK_AGAIN_DAYS later:
 * the same figures then and now, said as "since then", never "because of".
 *
 * Work Pulse holds no count of how much each person produced, only whether a session produced
 * something, so no card here can say how many people a gap is worth.
 * Measured and judged figures are never added together: depth is the classifier's judgement of
 * each prompt; time and output are measured. The by-hand estimate is not used on this page.
 */
import { LOOK_AGAIN_DAYS, type DecisionRecord } from '@/lib/pulse/code/decision-log';
import { GAP_MIN, MIN_GROUP, MIN_MEASURED, WINDOW_DAYS, type WorkGroups } from '@/lib/pulse/cowork/work-groups';
import type {
  Evenings, KeyPeople, Rollout, StandardJob, TimeFreed, Wave, WorkFinds,
} from '@/lib/pulse/cowork/so-what-finds';
import { HARDLY_USED_BASIS, HARDLY_USED_NOT_COMPARABLE, hardlyUsedWords, type HardlyUsed } from '@/lib/pulse/hardly-used';
import { tierNamesOr, type TierNames } from '@/lib/pulse/tier-names';
import { cleanTitle } from '@/lib/pulse/capability-title';
import { NO_TOOL_BOTH_TIMES, pickTools, thenAndNow, type ByTool } from '@/lib/pulse/like-for-like';

export type CardKind = 'hire' | 'backfill' | 'standard_job' | 'expand' | 'rarely_used' | 'key_people' | 'rollout' | 'time_freed' | 'evenings';

/** The cards the page finds on its own, in the order they are listed when they touch as many people. */
export const FOUND_CARDS: CardKind[] = ['standard_job', 'time_freed', 'expand', 'rarely_used', 'key_people', 'rollout', 'evenings'];
/** At most this many found cards, biggest first, as on Developer Pulse. */
export const MAX_FOUND = 5;
/**
 * Work Pulse's decisions share the decision log with Developer Pulse's, so each card id is stored
 * with this in front of it. Developer Pulse never reads a card that starts with it.
 */
export const DECISION_PREFIX = 'work.';

/** What a leader can choose. */
export type Choice = 'go' | 'hold';
/** What the page recommends. 'none' where its figures cannot say either way, and the choice is the leader's. */
export type Recommendation = Choice | 'none';

/** What an asked card freezes the day it is decided. */
export interface CardFigures {
  deepPeople: number;
  shallowPeople: number;
  deepShare: number | null;
  shallowShare: number | null;
}

/** The one figure a found card is judged on later, so its decision gets a follow-up too. */
export interface Measure {
  label: string;
  value: number;
  unit: string;
  lowerIsBetter: boolean;
  /** For a time, the compared tools' own times, so a later look compares each tool with itself. */
  byTool?: ByTool;
  /** How the figure was counted, where that has changed: two bases are never compared. */
  basis?: string;
}

export interface Decided {
  chosen: Choice;
  recommended: Recommendation;
  by: string;
  at: number;
  note: string | null;
  lookAgainAt: number;
  /** Null until the look-again date has passed. */
  followUp: null | { sentence: string };
}

export interface Card {
  kind: CardKind;
  /** The card as the decision log knows it, without DECISION_PREFIX: the kind, plus its subject
   *  where there can be several of one kind. */
  cardId: string;
  /** cardId and team together: what the page keys a card by. */
  key: string;
  /** The team a card is about. A card about the whole organisation uses EVERYONE. */
  department: string;
  /** How many people the decision touches: the found cards are listed biggest first by it. */
  touches: number;
  headline: string;
  body: string[];
  /** What the picture or the figures are, and whether they are measured or judged. */
  caption: string;
  /** What this page cannot see. Said wherever it applies. */
  cannotSee: string;
  /** The two groups behind a team card. */
  groups: WorkGroups | null;
  measure?: Measure;
  recommended: Recommendation;
  buttons: { go: string; hold: string };
  decided: Decided | null;
  /** Set instead of a recommendation when the figures cannot answer the question. */
  refusal: string | null;
  /** The page that shows the work behind the card, for its team. Null when no page does. */
  link: string | null;
}

export type Question = 'hire' | 'backfill';

/** How the cards name the two groups, from the tier names an admin has set. */
export interface GroupWords {
  /** The work the first group mostly does: the top two tiers, e.g. "Meaningful or Frontier work". */
  deep: string;
  /** The work everyone else mostly does: the first tier, e.g. "Administrative work". */
  other: string;
}

export function groupWords(names?: TierNames | null): GroupWords {
  const t = tierNamesOr(names);
  return { deep: `${t.t2} or ${t.t3} work`, other: `${t.t1} work` };
}

export interface SoWhat {
  /** Teams a leader can ask about, biggest first. */
  teams: string[];
  /** How the cards and the picture name the two groups. */
  words: GroupWords;
  asked: { department: string; question: Question; hires: number } | null;
  cards: Card[];
  lookAgainDays: number;
  windowDays: number;
}

/** A card about the whole organisation rather than one team. */
export const EVERYONE = 'Everyone';

const people = (c: number) => `${c.toLocaleString('en-GB')} ${c === 1 ? 'person' : 'people'}`;
const num = (c: number) => c.toLocaleString('en-GB');
/** A stored capability title as the kind of work alone, in sentence case: "Template population". */
const capabilityName = (title: string) => { const t = cleanTitle(title).trim(); return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(); };
const pct = (v: number) => `${Math.round(v * 100)}%`;
const hiresWord = (h: number) => (h === 1 ? 'hire' : 'hires');
const dateWord = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const teamLink = (d: string) => `/pulse/coaching?department=${encodeURIComponent(d)}`;

export function cardFigures(g: WorkGroups): CardFigures {
  return { deepPeople: g.deep.people, shallowPeople: g.shallow.people, deepShare: g.deep.share, shallowShare: g.shallow.share };
}

/** Why a team's figures cannot answer a question, in plain words. Null when they can. */
export function refusalFor(g: WorkGroups, w: GroupWords = groupWords()): string | null {
  if (g.verdict === 'too_few') {
    const small = [
      g.deep.people < MIN_GROUP ? `${people(g.deep.people)} mostly ${g.deep.people === 1 ? 'does' : 'do'} ${w.deep}` : null,
      g.shallow.people < MIN_GROUP ? `${people(g.shallow.people)} mostly ${g.shallow.people === 1 ? 'does' : 'do'} ${w.other}` : null,
    ].filter(Boolean).join(' and ');
    return `Too few people to compare. Only ${small}, and comparing groups that small would single people out.`;
  }
  if (g.verdict === 'not_measured') {
    return `Too little to compare yet. Each group needs at least ${MIN_MEASURED} sessions where we could see whether something was made.`;
  }
  if (g.verdict === 'no_output') {
    return `There is nothing to compare: no session in either group made something in the last ${WINDOW_DAYS} days.`;
  }
  return null;
}

/** The people left off the picture, if any. */
function cannotSeeLine(g: WorkGroups): string {
  const left = g.light + g.hardly;
  return left > 0 ? `${people(left)} used it too little to include.` : '';
}

const groupsCaption = () =>
  `One dot per person, last ${WINDOW_DAYS} days. A session makes something when it saves, sends or publishes a file, or makes an artifact.`;

/** The two groups, side by side: who they are and how often their sessions make something. */
function gapLines(g: WorkGroups, w: GroupWords): string[] {
  return [
    `${g.deep.people} of the team's ${g.deep.people + g.shallow.people} people mostly do ${w.deep}: ${pct(g.deep.share!)} of their sessions make something.`,
    `The other ${g.shallow.people} mostly do ${w.other}: ${pct(g.shallow.share!)} of their sessions make something.`,
  ];
}

/** Why there is no gap to close, with both shares. */
function noGapLine(g: WorkGroups, w: GroupWords): string {
  if (g.shallow.people === 0) return `All ${g.deep.people} people already mostly do ${w.deep}.`;
  const deep = pct(g.deep.share!), shallow = pct(g.shallow.share!);
  if (deep === shallow) return `The ${g.deep.people} who mostly do ${w.deep} make something about as often as the other ${g.shallow.people} (both ${deep}).`;
  const how = g.gap !== null && g.gap > 0 ? 'a little more often than' : 'no more often than';
  return `The ${g.deep.people} who mostly do ${w.deep} make something ${how} the other ${g.shallow.people} (${deep} against ${shallow}).`;
}

const coachLine = (g: WorkGroups) =>
  `Help the other ${g.shallow.people} work like the first ${g.deep.people}, then look again in ${LOOK_AGAIN_DAYS} days.`;

/** With no gap to close, coaching is no answer, and nothing here shows how much work the team has. */
const noGapLines = (g: WorkGroups) => [
  ...(g.shallow.people > 0 ? ['Coaching the others would not close a gap here.'] : []),
  'This page cannot see whether the team has too much work.',
];

/** Should this team hire? Coach first while there is a gap to close. With none the page recommends nothing. */
export function hireCard(g: WorkGroups, hires: number, decision: DecisionRecord | undefined, nowS: number, w: GroupWords = groupWords()): Card {
  const refusal = refusalFor(g, w);
  const gap = refusal === null && g.gap !== null && g.gap >= GAP_MIN;
  const asked = `${g.department} asked for ${hires} ${hiresWord(hires)}.`;
  const body: string[] = [];
  let headline: string;
  if (refusal !== null) {
    headline = asked;
    body.push(refusal);
  } else if (gap) {
    headline = `${asked} Coach the ${g.shallow.people} first.`;
    body.push(...gapLines(g, w), coachLine(g));
  } else {
    headline = `${asked} There is no gap to coach.`;
    body.push(noGapLine(g, w), ...noGapLines(g));
  }
  const recommended: Recommendation = refusal === null && gap ? 'hold' : 'none';
  return {
    kind: 'hire', cardId: 'hire', key: `hire:${g.department}`, department: g.department, touches: g.people,
    headline, body, caption: groupsCaption(), cannotSee: cannotSeeLine(g), groups: g,
    recommended,
    // Once decided, the words are the ones chosen from that day, not today's.
    buttons: (decision?.recommended ?? recommended) === 'hold'
      ? { hold: 'Coach first', go: 'Hire anyway' }
      : { go: `Approve the ${hiresWord(hires)}`, hold: 'Hold' },
    decided: decidedFrom(decision, g, nowS, w),
    refusal,
    link: `/pulse/dept?dept=${encodeURIComponent(g.department)}`,
  };
}

/** Someone has left. Coach first while there is a gap to close. With none the page recommends nothing. */
export function backfillCard(g: WorkGroups, decision: DecisionRecord | undefined, nowS: number, w: GroupWords = groupWords()): Card {
  const refusal = refusalFor(g, w);
  const gap = refusal === null && g.gap !== null && g.gap >= GAP_MIN;
  const left = `Someone has left ${g.department}.`;
  const body: string[] = [];
  let headline: string;
  if (refusal !== null) {
    headline = left;
    body.push(refusal);
  } else if (gap) {
    headline = `${left} Coach the ${g.shallow.people} before replacing them.`;
    body.push(...gapLines(g, w), coachLine(g));
  } else {
    headline = `${left} There is no gap to coach.`;
    body.push(noGapLine(g, w), ...noGapLines(g));
  }
  const recommended: Recommendation = refusal === null && gap ? 'hold' : 'none';
  return {
    kind: 'backfill', cardId: 'backfill', key: `backfill:${g.department}`, department: g.department, touches: g.people,
    headline, body, caption: groupsCaption(), cannotSee: cannotSeeLine(g), groups: g,
    recommended,
    buttons: (decision?.recommended ?? recommended) === 'hold' ? { hold: 'Coach first', go: 'Replace anyway' } : { go: 'Replace them', hold: 'Hold' },
    decided: decidedFrom(decision, g, nowS, w),
    refusal,
    link: `/pulse/dept?dept=${encodeURIComponent(g.department)}`,
  };
}

/** The decided state of an asked card, and the follow-up once the look-again date has passed. */
export function decidedFrom(d: DecisionRecord | undefined, g: WorkGroups, nowS: number, w: GroupWords = groupWords()): Decided | null {
  if (!d) return null;
  const then = d.figures as unknown as CardFigures;
  return {
    chosen: d.chosen as Choice,
    recommended: d.recommended as Recommendation,
    by: d.decidedBy,
    at: d.decidedAt,
    note: d.note,
    lookAgainAt: d.lookAgainAt,
    followUp: nowS >= d.lookAgainAt ? { sentence: followUpSentence(then, cardFigures(g), w) } : null,
  };
}

/** What arrived since. Says "since then", never "because of", and says plainly when nothing moved. */
export function followUpSentence(then: CardFigures, now: CardFigures, w: GroupWords = groupWords()): string {
  const thenTotal = then.deepPeople + then.shallowPeople;
  const nowTotal = now.deepPeople + now.shallowPeople;
  const parts: string[] = [];
  if (thenTotal > 0 && nowTotal > 0) {
    parts.push(now.deepPeople === then.deepPeople
      ? `${now.deepPeople} of ${nowTotal} mostly ${now.deepPeople === 1 ? 'does' : 'do'} ${w.deep}, the same as then.`
      : `Since then, ${now.deepPeople} of ${nowTotal} mostly ${now.deepPeople === 1 ? 'does' : 'do'} ${w.deep}. It was ${then.deepPeople} of ${thenTotal} when you decided.`);
  }
  if (then.shallowShare !== null && now.shallowShare !== null) {
    const moved = Math.round((now.shallowShare - then.shallowShare) * 100);
    parts.push(moved === 0
      ? `The rest still make something in ${pct(now.shallowShare)} of their sessions, as they did then.`
      : `The rest now make something in ${pct(now.shallowShare)} of their sessions, against ${pct(then.shallowShare)} then.`);
  } else {
    parts.push('Too little was measured to compare what the sessions made.');
  }
  return parts.join(' ');
}

/** What the card's own figure did since the decision. Never says the decision caused it. */
export function measureSentence(then: Measure, now: Measure): string {
  const same = Math.abs(now.value - then.value) < 0.05 * Math.max(Math.abs(then.value), 1);
  // Worded from the card's current label, so decisions saved under an older label read correctly too.
  if (same) return `${now.label} is about where it was: ${fig(then)} then, ${fig(now)} now.`;
  const better = now.lowerIsBetter ? now.value < then.value : now.value > then.value;
  // Said against the card's aim, not the leader's: they may have chosen "Not now".
  return `Since then, ${now.label.toLowerCase()} has gone from ${fig(then)} to ${fig(now)}, which is ${better ? 'the way this card aimed for' : 'the opposite of what this card aimed for'}.`;
}

const fig = (m: Measure) => {
  if (m.unit === ' weeks') return weeksWord(m.value);
  const value = Math.round(m.value * 10) / 10;
  return `${value}${value === 1 && m.unit === ' minutes' ? ' minute' : m.unit}`;
};

interface FoundShell {
  kind: CardKind;
  cardId: string;
  department: string;
  touches: number;
  headline: string;
  body: string[];
  caption: string;
  measure: Measure;
  /** The follow-up's sentence, for a figure that takes more than its value then and now. */
  since?: (then: Measure) => string;
  link: string | null;
  recommended?: Choice;
  buttons?: { go: string; hold: string };
  cannotSee?: string;
}

/** The shell every found card shares: one move, two buttons, and a follow-up on its own figure. */
function foundCard(c: FoundShell, decision: DecisionRecord | undefined, nowS: number): Card {
  const then = decision ? (decision.figures as { measure?: Measure }).measure : undefined;
  const due = decision ? nowS >= decision.lookAgainAt : false;
  return {
    kind: c.kind,
    cardId: c.cardId,
    key: `${c.cardId}:${c.department}`,
    department: c.department,
    touches: c.touches,
    headline: c.headline,
    body: c.body,
    caption: c.caption,
    cannotSee: c.cannotSee ?? '',
    groups: null,
    measure: c.measure,
    recommended: c.recommended ?? 'go',
    buttons: c.buttons ?? { go: "We'll do this", hold: 'Not now' },
    decided: decision
      ? {
          chosen: decision.chosen as Choice,
          recommended: decision.recommended as Recommendation,
          by: decision.decidedBy,
          at: decision.decidedAt,
          note: decision.note,
          lookAgainAt: decision.lookAgainAt,
          followUp: due && then ? { sentence: c.since ? c.since(then) : measureSentence(then, c.measure) } : null,
        }
      : null,
    refusal: null,
    link: c.link,
  };
}

/** Minutes said the way a person would say them. */
function minutesWord(mins: number): string {
  if (mins < 90) return `${Math.round(mins)} ${Math.round(mins) === 1 ? 'minute' : 'minutes'}`;
  return `${Math.round((mins / 60) * 10) / 10} hours`;
}

/** Weeks said the way a person would say them. Under one is not "0 weeks". */
function weeksWord(weeks: number): string {
  if (weeks < 1) return 'under a week';
  const w = Math.round(weeks * 10) / 10;
  return `${w} ${w === 1 ? 'week' : 'weeks'}`;
}

/** Make a kind of work several people repeat with no skill behind it the standard way. */
export function standardJobCard(j: StandardJob, decision: DecisionRecord | undefined, nowS: number, w: GroupWords = groupWords()): Card {
  const body = [
    // A decided card is still read after people start using a skill, so this follows the figure.
    `${num(j.people)} people in ${j.department} did ${j.label} ${num(j.prompts)} times in the last ${WINDOW_DAYS} days, across ${num(j.sessions)} ${j.sessions === 1 ? 'session' : 'sessions'}. ${j.skillShare === 0 ? 'None of them used a skill.' : `${pct(j.skillShare)} of those sessions used a skill.`}`,
  ];
  if (j.measuredHours !== null) body.push(`It took ${minutesWord(j.measuredHours * 60)} of measured time.`);
  if (j.deepMinutes !== null && j.otherMinutes !== null) {
    body.push(`${j.onlyIn ? `In ${j.onlyIn}, a session of it done as ${w.deep}` : `Done as ${w.deep}, a session of it`} took ${minutesWord(j.deepMinutes)}. Otherwise it took ${minutesWord(j.otherMinutes)}.`);
  }
  return foundCard({
    kind: 'standard_job',
    cardId: `standard_job:${j.taskType}`,
    department: j.department,
    touches: j.people,
    headline: `Make ${j.label} a standard skill in ${j.department}.`,
    body,
    caption: `Counted from prompts over the last ${WINDOW_DAYS} days. Times are measured time in the tool.${j.compared.length > 1 ? ' Each tool is compared with itself.' : ''}`,
    measure: { label: 'The share of its sessions that used a skill', value: j.skillShare * 100, unit: '%', lowerIsBetter: false },
    link: teamLink(j.department),
  }, decision, nowS);
}

/** Give it to the next wave of people, or hold: how long the last waves took to get there. */
export function expandCard(waves: Wave[], decision: DecisionRecord | undefined, nowS: number, w: GroupWords = groupWords()): Card | null {
  const measured = waves.filter(w => w.weeksToHalf !== null);
  const last = measured[0];
  if (!last) return null;
  // The newest wave may not be halfway yet; then the card is about the latest one that is.
  const newest = waves[0] === last;
  const body = [
    `${newest ? 'Your last wave' : 'Your latest wave to get there'}, of ${last.people}, took ${weeksWord(last.weeksToHalf!)} for half of them to start doing ${w.deep}.`,
    `${last.reached === last.people ? (last.people === 1 ? 'They have' : `All ${last.people} have`) : `${last.reached} of the ${last.people} have`} got there so far.`,
  ];
  if (measured.length > 1) {
    const before = measured[1];
    // Compared in the words shown, so "under a week" against "under a week" never reads as longer.
    body.push(`The wave before took ${weeksWord(before.weeksToHalf!)}, so the time to get there is ${weeksWord(last.weeksToHalf ?? 0) === weeksWord(before.weeksToHalf!) || (last.weeksToHalf ?? 0) <= (before.weeksToHalf ?? 0) ? 'holding or improving' : 'getting longer'}.`);
  }
  return foundCard({
    kind: 'expand',
    cardId: 'expand',
    department: EVERYONE,
    touches: last.people,
    headline: (last.weeksToHalf ?? 0) <= 12 ? 'Give AI to the next wave of people.' : 'Hold the next wave until this one lands.',
    body,
    caption: `A wave is everyone who started in the same month.`,
    measure: { label: 'The time for half a wave to get there', value: last.weeksToHalf ?? 0, unit: ' weeks', lowerIsBetter: true },
    link: null,
  }, decision, nowS);
}

/** People who have used Claude or ChatGPT and have hardly used any product since. */
export function rarelyUsedCard(r: HardlyUsed, decision: DecisionRecord | undefined, nowS: number): Card {
  const { headline, body, caption } = hardlyUsedWords(r);
  const measure: Measure = { label: 'The number of people who have hardly used it', value: r.people, unit: '', lowerIsBetter: true, basis: HARDLY_USED_BASIS };
  return foundCard({
    kind: 'rarely_used',
    cardId: 'rarely_used',
    department: EVERYONE,
    touches: r.people,
    headline,
    body,
    caption,
    measure,
    since: then => (then.basis === HARDLY_USED_BASIS ? measureSentence(then, measure) : HARDLY_USED_NOT_COMPARABLE),
    link: null,
  }, decision, nowS);
}

/** A team where one or two people hold most of the meaningful work. */
export function keyPeopleCard(k: KeyPeople, decision: DecisionRecord | undefined, nowS: number, w: GroupWords = groupWords()): Card {
  const who = k.holders === 1 ? 'one person' : 'two people';
  const body = [`${pct(k.share)} of the ${w.deep} in this team of ${k.people} comes from ${who}.`];
  if (k.soloKinds > 0) {
    body.push(`${k.soloKinds === 1 ? 'One kind' : `${k.soloKinds} kinds`} of work in the team ${k.soloKinds === 1 ? 'is' : 'are'} done by one person alone.`);
  }
  body.push('If they leave, the team loses how it is done.');
  return foundCard({
    kind: 'key_people',
    cardId: 'key_people',
    department: k.department,
    touches: k.people,
    headline: `Spread what ${who} in ${k.department} ${k.holders === 1 ? 'knows' : 'know'}.`,
    body,
    caption: `Counted from prompts over the last ${WINDOW_DAYS} days.`,
    measure: { label: 'The share held by those people', value: k.share * 100, unit: '%', lowerIsBetter: true },
    link: teamLink(k.department),
  }, decision, nowS);
}

/** A new way of working one team confirmed, where other teams do the same kind of work. */
export function rolloutCard(r: Rollout, decision: DecisionRecord | undefined, nowS: number): Card {
  return foundCard({
    kind: 'rollout',
    cardId: `rollout:${r.eventId}`,
    department: r.department,
    touches: r.people,
    headline: `Take "${capabilityName(r.title)}" from ${r.department} to ${r.teams} more ${r.teams === 1 ? 'team' : 'teams'}.`,
    body: [
      `It was confirmed as a new way of working in ${r.department} on ${dateWord(r.confirmedAt)}.`,
      `${people(r.people)} in ${r.teams} other ${r.teams === 1 ? 'team' : 'teams'} did the same kind of work, ${r.label}, in the last ${WINDOW_DAYS} days.`,
    ],
    caption: `Confirmed on New ways of working. People are counted from prompts.`,
    measure: { label: 'The number of teams with a confirmed way of working for it', value: r.teamsWithOne, unit: '', lowerIsBetter: false },
    link: '/pulse/cio',
  }, decision, nowS);
}

/** A kind of work whose sessions a team now finishes far sooner. Shorter sessions are not time saved by themselves, so the card asks. */
export function timeFreedCard(t: TimeFreed, decision: DecisionRecord | undefined, nowS: number): Card {
  const measure: Measure = {
    label: 'The time a session takes', value: t.nowMinutes ?? t.nowOverall, unit: ' minutes', lowerIsBetter: true,
    byTool: pickTools(t.nowByTool, tool => t.compared.includes(tool)),
  };
  // Said from the minutes as shown. A decided card stays after the work stops being quicker.
  const [nowWords, beforeWords] = [t.nowMinutes, t.beforeMinutes].map(m => (m === null ? null : minutesWord(m)));
  const quicker = t.nowMinutes !== null && t.beforeMinutes !== null && t.nowMinutes < t.beforeMinutes && nowWords !== beforeWords;
  const change = quicker ? `down from ${beforeWords} in` : nowWords === beforeWords ? 'the same as in' : `up from ${beforeWords} in`;
  const work = `${t.label} in ${t.department}`;
  // A decision saved under the card's earlier wording keeps the button it was made with.
  const plannedForTime = decision?.headline.endsWith(' has freed.') ?? false;
  return foundCard({
    kind: 'time_freed',
    cardId: `time_freed:${t.taskType}`,
    department: t.department,
    touches: t.people,
    headline: quicker ? `Ask why sessions of ${work} are shorter.` : `Look again at how long sessions of ${work} take.`,
    body: t.nowMinutes === null || t.beforeMinutes === null ? [
      `No one tool had enough sessions of ${t.label} in both periods to compare.`,
    ] : [
      `A session of ${t.label}${t.onlyIn ? ` in ${t.onlyIn}` : ''} now takes ${nowWords}, ${change} the ${WINDOW_DAYS} days to ${dateWord(t.beforeFrom + WINDOW_DAYS * 86400)}.`,
      ...(!quicker ? ['Its sessions are not shorter now.'] : [
        `At ${num(t.sessions)} ${t.sessions === 1 ? 'session' : 'sessions'} a month, that is about ${minutesWord(t.hoursAMonth * 60)} less session time a month.`,
        'It may be time saved, or the same work split into more, shorter sessions. Asking the team is the way to know.',
      ]),
    ],
    caption: `Measured time in the tool, last ${WINDOW_DAYS} days against the ${WINDOW_DAYS} days that ended two months ago.${quicker ? ' It does not count time spent outside the tool.' : ''}${t.compared.length > 1 ? ' Each tool is compared with itself.' : ''}`,
    measure,
    since: then => {
      const pair = thenAndNow(then, t.nowByTool, t.nowOverall);
      // Then and now only: a shorter session is neither good nor bad by itself.
      return pair ? `A session took ${fig({ ...then, value: pair.then })} when you decided, and takes ${fig({ ...measure, value: pair.now })} now.` : NO_TOOL_BOTH_TIMES;
    },
    link: null,
    buttons: { go: plannedForTime ? 'Plan for the time' : 'Look into it', hold: 'Not now' },
  }, decision, nowS);
}

/** A team doing far more of its AI work out of hours than the organisation. Counts only. */
export function eveningsCard(e: Evenings, decision: DecisionRecord | undefined, nowS: number): Card {
  return foundCard({
    kind: 'evenings',
    cardId: 'evenings',
    department: e.department,
    touches: e.people,
    headline: `Look at the workload in ${e.department}.`,
    body: [
      `${pct(e.share)} of the AI work in ${e.department} in the last ${WINDOW_DAYS} days was in the evening or at the weekend, against ${pct(e.orgShare)} across the organisation.`,
      `${num(e.peopleOutOfHours)} of the ${num(e.people)} people in the team did some of it then.`,
      'It may be choice, deadlines or too much work. Asking the team is the way to know.',
    ],
    caption: `Measured from when each prompt was sent, in ${e.timezone} time: weekdays before 7am or from 7pm, and weekends. Everyone is read in that one time zone, so people working in another can look out of hours when they are not. A count for the team, never about one person.`,
    measure: { label: 'The share of its AI work out of hours', value: e.share * 100, unit: '%', lowerIsBetter: true },
    link: null,
    buttons: { go: 'Look into it', hold: 'Not now' },
  }, decision, nowS);
}

export interface BuildInput {
  groups: WorkGroups[];
  /** Work Pulse's decisions, with DECISION_PREFIX already taken off their card ids. */
  decisions: DecisionRecord[];
  asked: { department: string; question: Question; hires: number } | null;
  /** What the page found on its own. Omitted where only the asked question matters. */
  finds?: WorkFinds;
  nowS: number;
  /** The tier names an admin has set; the shipped names when left out. */
  tierNames?: TierNames | null;
}

/** The page: the question at the top, and a card for each choice, biggest first. */
export function buildSoWhat({ groups, decisions, asked, finds, nowS, tierNames }: BuildInput): SoWhat {
  const w = groupWords(tierNames);
  const byKey = new Map(decisions.map(d => [`${d.card}:${d.department}`, d]));
  const cards: Card[] = [];

  // Only the question that was asked is answered: a backfill card nobody asked for reads as
  // though somebody has left.
  if (asked) {
    const g = groups.find(x => x.department === asked.department);
    if (g && asked.question === 'hire') cards.push(hireCard(g, asked.hires, byKey.get(`hire:${g.department}`), nowS, w));
    if (g && asked.question === 'backfill') cards.push(backfillCard(g, byKey.get(`backfill:${g.department}`), nowS, w));
  }

  if (finds) {
    const found: Card[] = [];
    for (const j of finds.jobs) found.push(standardJobCard(j, byKey.get(`standard_job:${j.taskType}:${j.department}`), nowS, w));
    const expand = expandCard(finds.waves, byKey.get(`expand:${EVERYONE}`), nowS, w);
    if (expand) found.push(expand);
    if (finds.rarelyUsed) found.push(rarelyUsedCard(finds.rarelyUsed, byKey.get(`rarely_used:${EVERYONE}`), nowS));
    for (const k of finds.keyPeople) found.push(keyPeopleCard(k, byKey.get(`key_people:${k.department}`), nowS, w));
    for (const r of finds.rollouts) found.push(rolloutCard(r, byKey.get(`rollout:${r.eventId}:${r.department}`), nowS));
    for (const t of finds.timeFreed) found.push(timeFreedCard(t, byKey.get(`time_freed:${t.taskType}:${t.department}`), nowS));
    for (const e of finds.evenings) found.push(eveningsCard(e, byKey.get(`evenings:${e.department}`), nowS));
    // Biggest first by how many people the decision touches; a tie keeps the order above, so a
    // recurring job leads. A decision due its follow-up is never dropped by the limit.
    const order = (c: Card) => FOUND_CARDS.indexOf(c.kind);
    const ranked = found
      .map((c, i) => ({ c, i }))
      .sort((a, b) => b.c.touches - a.c.touches || order(a.c) - order(b.c) || a.i - b.i)
      .map(x => x.c);
    const seen = new Set<string>();
    let shown = 0;
    for (const c of ranked) {
      if (seen.has(c.key)) continue;
      seen.add(c.key);
      if (shown < MAX_FOUND || c.decided) {
        cards.push(c);
        if (!c.decided) shown++;
      }
    }
  }

  // A decision already taken comes back to the top once it is due to be looked at again.
  cards.sort((a, b) => Number(!!b.decided?.followUp) - Number(!!a.decided?.followUp));

  return { teams: groups.map(g => g.department), words: w, asked, cards, lookAgainDays: LOOK_AGAIN_DAYS, windowDays: WINDOW_DAYS };
}

/** The decision log's rows that belong to Work Pulse, with DECISION_PREFIX taken off. */
export function workDecisions(all: DecisionRecord[]): DecisionRecord[] {
  return all.filter(d => d.card.startsWith(DECISION_PREFIX)).map(d => ({ ...d, card: d.card.slice(DECISION_PREFIX.length) }));
}
