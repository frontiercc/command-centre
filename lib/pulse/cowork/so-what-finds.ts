// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The choices Work Pulse So What finds on its own, rather than the ones a leader asks about. Each is
 * a move, what it gets, and the proof, read from figures this product already holds:
 *
 *  - A kind of work several people in a team repeat with no skill behind it (Team coaching's rule),
 *    with the measured time it took, split by whether the session was meaningful work.
 *  - How long each wave of new people took to start doing meaningful work.
 *  - People who were given it and have hardly used it since.
 *  - Teams where one or two people hold most of the meaningful work.
 *  - A new way of working a manager confirmed in one team, where other teams do the same work.
 *  - A kind of work a team now does far quicker than it did two months ago: time it has freed.
 *  - A team doing much more of its AI work in the evening or at weekends than the organisation.
 *
 * Every find works on whatever platforms a customer has: none needs two to be in use. Time here is
 * MEASURED active time, never the by-hand estimate. Depth (meaningful or not) and the kind of work
 * are the classifier's judgement of each prompt, and the cards that use them say so.
 */
import { PC_MESSAGE } from '@/lib/pulse/classification-message';
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { loginJoinSql } from '@/lib/pulse/department-members';
import { rawAll } from '@/lib/db/raw';
import { getConfigValue } from '@/lib/config';
import { vendorClause } from '@/lib/dashboard/product-sql';
import { skillVendor } from '@/lib/pulse/vendor-filter';
import { isWorkPulseSurface } from '@/lib/pulse/work-surfaces';
import { keptFirstDates, firstDatesCompleteFrom, measurableWaves } from '@/lib/pulse/first-dates';
import { MECHANISM_TASK_TYPES } from '@/lib/finance/model-efficiency';
import { kindLabel } from '@/lib/pulse/cowork/coaching-words';
import {
  HARDLY_USED_SESSIONS, REPEAT_MIN_PEOPLE, REPEAT_MIN_PROMPTS,
} from '@/lib/pulse/cowork/coaching-figures';
import { NO_DEPARTMENT, departmentSql, judgedPrompts, notMechanism } from '@/lib/pulse/cowork/judged-prompts';
import { MIN_GROUP, WINDOW_DAYS, readSessionTotals, type KindTime, type PromptRow, type WorkData, type WorkTool } from '@/lib/pulse/cowork/work-groups';
import { likeForLike, overallAverage, pickTools, type ByTool } from '@/lib/pulse/like-for-like';
import type { Vendor } from '@/lib/dashboard/vendor';

const DAY = 86400;
/** Each side of a job's time split needs this many measured sessions in a tool before that tool is compared. */
export const JOB_MIN_SESSIONS = 5;
/** How far back a person counts as having been given it and hardly used it since. */
export const RARELY_USED_DAYS = 90;
/** A team where this share of the meaningful work sits with one or two people relies on them. */
export const KEY_PERSON_SHARE = 0.6;
/** A wave of new people smaller than this is not a wave. */
export const WAVE_MIN_PEOPLE = 5;
/** Time freed compares the last WINDOW_DAYS with the WINDOW_DAYS that ended this many days ago. */
export const EARLIER_ENDS_DAYS = 60;
/** Each window needs this many measured sessions of the kind of work in a tool before that tool is compared. */
export const FREED_MIN_SESSIONS = 5;
/** A session of it has to take at least this much less time now to count as time freed... */
export const FREED_MIN_DROP = 0.2;
/** ...and free at least this many hours a month. */
export const FREED_MIN_HOURS = 1;
/** A team needs this many people, and this many prompts, before its hours are compared. */
export const EVENING_MIN_PEOPLE = 5;
export const EVENING_MIN_PROMPTS = 50;
/** Its share of work out of hours has to be at least this, and this many times the organisation's. */
export const EVENING_MIN_SHARE = 0.2;
export const EVENING_TIMES_ORG = 2;
/** Out of hours: before this hour or from this hour on a weekday, and all weekend, in local time. */
export const DAY_STARTS = 7;
export const DAY_ENDS = 19;

export interface StandardJob {
  department: string;
  taskType: string;
  label: string;
  people: number;
  prompts: number;
  sessions: number;
  /** Measured time across the job's sessions. Null when none was measured. */
  measuredHours: number | null;
  /** Measured minutes a session, in sessions that were meaningful work and in the rest, each tool
   *  compared with itself. Both null unless a tool has JOB_MIN_SESSIONS measured sessions of each. */
  deepMinutes: number | null;
  otherMinutes: number | null;
  /** The tools compared, and the one tool's name when others did this work too. */
  compared: string[];
  onlyIn: string | null;
  /** Share of the job's sessions that used a skill: the figure its follow-up reads. */
  skillShare: number;
}

export interface Wave {
  /** The month the wave started, as YYYY-MM. */
  month: string;
  people: number;
  /** How many of them have done meaningful work so far. */
  reached: number;
  /** Weeks from their first prompt to half the wave getting there. Null when half never did. */
  weeksToHalf: number | null;
}

export interface RarelyUsed { people: number; costAMonth: number | null; days: number }

export interface KeyPeople {
  department: string;
  people: number;
  /** How many people hold the share below. One or two. */
  holders: number;
  share: number;
  /** Kinds of work in the team only one person does at all. */
  soloKinds: number;
}

export interface TimeFreed {
  department: string;
  taskType: string;
  label: string;
  /** People in the team doing this work in the last WINDOW_DAYS. */
  people: number;
  /** Measured minutes a session, in the earlier window and now, each tool compared with itself.
   *  Null only on a decided card whose tools can no longer be compared. */
  beforeMinutes: number | null;
  nowMinutes: number | null;
  /** The earlier window's first day, for the card to name the month. */
  beforeFrom: number;
  /** Sessions of it in the compared tools in the last WINDOW_DAYS, and the hours a month the quicker time frees at that rate. */
  sessions: number;
  hoursAMonth: number;
  /** The tools compared, and the one tool's name when others did this work too. */
  compared: string[];
  onlyIn: string | null;
  /** The last WINDOW_DAYS by tool, and every tool together: what a decision's follow-up reads. */
  nowByTool: ByTool;
  nowOverall: number;
}

export interface Evenings {
  department: string;
  people: number;
  /** People in the team with any work out of hours. */
  peopleOutOfHours: number;
  /** Share of the team's prompts out of hours, and the organisation's. */
  share: number;
  orgShare: number;
  timezone: string;
}

export interface Rollout {
  eventId: number;
  title: string;
  department: string;
  confirmedAt: number;
  taskType: string;
  label: string;
  /** Other teams that did the same kind of work in the window, and how many people in them. */
  teams: number;
  people: number;
  /** Teams with a confirmed new way of working of this kind: the figure its follow-up reads. */
  teamsWithOne: number;
}

export interface WorkFinds {
  jobs: StandardJob[];
  waves: Wave[];
  rarelyUsed: RarelyUsed | null;
  keyPeople: KeyPeople[];
  rollouts: Rollout[];
  timeFreed: TimeFreed[];
  evenings: Evenings[];
}

const n = (v: unknown) => Number(v ?? 0);
const dept = (r: { department: string | null }) => r.department || NO_DEPARTMENT;

/**
 * A card a leader has decided on, as its card id and team. A find that has since stopped meeting
 * its rule is still read for these, so the decision can come back with what happened since.
 */
export type Kept = (cardId: string, department: string) => boolean;
const keepNone: Kept = () => false;

/** The month a timestamp falls in, as YYYY-MM. */
export function monthOf(epochS: number): string {
  return new Date(epochS * 1000).toISOString().slice(0, 7);
}

/** One team's kind of work over the window, counted by the database. */
export interface JobRow {
  department: string;
  task_type: string;
  prompts: number | string;
  people: number | string;
  sessions: number | string;
  /** Prompts, and sessions, where the session used a skill. */
  prompts_with_skill: number | string;
  sessions_with_skill: number | string;
}

/** Every team's kinds of work since `since`, and how much of each had a skill in the session. */
export async function readJobs(vendor: Vendor, since: number): Promise<JobRow[]> {
  const client = await getTypedClient();
  return rawAll<JobRow>(client, sql`
    SELECT p.department, p.task_type, COUNT(*) AS prompts, COUNT(DISTINCT p.user_id) AS people,
           COUNT(DISTINCT p.session_id) AS sessions,
           COUNT(s.session_id) AS prompts_with_skill, COUNT(DISTINCT s.session_id) AS sessions_with_skill
    FROM (
      SELECT COALESCE(${departmentSql()}, ${NO_DEPARTMENT}) AS department, pc.task_type, pc.user_id, NULLIF(cm.session_id, '') AS session_id
      ${judgedPrompts(vendor, since)} AND ${notMechanism()}
    ) p
    LEFT JOIN (
      SELECT DISTINCT session_id FROM cowork_skill_invocations WHERE occurred_at >= ${since} AND ${skillVendor(vendor)}
    ) s ON s.session_id = p.session_id
    GROUP BY p.department, p.task_type
  `);
}

const TOOL_NAME: Record<WorkTool, string> = {
  cowork: 'Claude Cowork', office: 'Claude in Office and Google', claude_chat: 'Claude Chat', chatgpt: 'ChatGPT',
};
/** The one tool compared, by name, when the work was done in others too. */
const onlyTool = (compared: string[] | undefined, used: ByTool): string | null =>
  (compared?.length === 1 && Object.keys(used).length > 1 ? TOOL_NAME[compared[0] as WorkTool] : null);

/** Work several people in a team repeat with no skill behind it, with the measured time it took. */
export function standardJobs(rows: JobRow[], times: KindTime[], kept: Kept = keepNone): StandardJob[] {
  // The job's sessions are the ones whose main kind of work it was, where their time was measured.
  const timeOf = (e: JobRow, deep: boolean) => times
    .filter(t => t.department === e.department && t.taskType === e.task_type && t.deep === deep)
    .reduce<ByTool>((a, t) => {
      const tool = (a[t.tool] ??= { sessions: 0, minutes: 0 });
      tool.sessions += t.sessions;
      tool.minutes += t.minutes;
      return a;
    }, {});
  const enough = (side: ByTool) => pickTools(side, (_, t) => t.sessions >= JOB_MIN_SESSIONS);
  return rows
    .filter(e => (n(e.prompts) >= REPEAT_MIN_PROMPTS && n(e.people) >= REPEAT_MIN_PEOPLE && n(e.prompts_with_skill) === 0)
      || kept(`standard_job:${e.task_type}`, e.department))
    .map(e => {
      const deep = timeOf(e, true);
      const other = timeOf(e, false);
      const pair = likeForLike(enough(deep), enough(other), enough(other));
      const timed = [...Object.values(deep), ...Object.values(other)];
      return {
        department: e.department,
        taskType: e.task_type,
        label: kindLabel(e.task_type),
        people: n(e.people),
        prompts: n(e.prompts),
        sessions: n(e.sessions),
        measuredHours: timed.length > 0 ? timed.reduce((a, t) => a + t.minutes, 0) / 60 : null,
        deepMinutes: pair?.a ?? null,
        otherMinutes: pair?.b ?? null,
        compared: pair?.tools ?? [],
        onlyIn: onlyTool(pair?.tools, { ...deep, ...other }),
        skillShare: n(e.sessions) > 0 ? n(e.sessions_with_skill) / n(e.sessions) : 0,
      };
    })
    .sort((a, b) => b.people - a.people || b.prompts - a.prompts || a.department.localeCompare(b.department) || a.taskType.localeCompare(b.taskType));
}

/** Teams where one or two people hold most of the meaningful work. */
export function keyPeople(rows: PromptRow[], kept: Kept = keepNone): KeyPeople[] {
  const deepBy = new Map<string, Map<string, number>>();
  const teamPeople = new Map<string, Set<string>>();
  const kindPeople = new Map<string, Map<string, Map<string, number>>>();
  for (const r of rows) {
    const d = dept(r);
    if (!teamPeople.has(d)) teamPeople.set(d, new Set());
    teamPeople.get(d)!.add(r.user_id);
    if (!MECHANISM_TASK_TYPES.has(r.task_type)) {
      const kinds = kindPeople.get(d) ?? new Map<string, Map<string, number>>();
      const who = kinds.get(r.task_type) ?? new Map<string, number>();
      who.set(r.user_id, (who.get(r.user_id) ?? 0) + n(r.prompts));
      kinds.set(r.task_type, who);
      kindPeople.set(d, kinds);
    }
    if (n(r.tier) < 2) continue;
    const t = deepBy.get(d) ?? new Map<string, number>();
    t.set(r.user_id, (t.get(r.user_id) ?? 0) + n(r.prompts));
    deepBy.set(d, t);
  }
  const out: KeyPeople[] = [];
  for (const [department, counts] of deepBy) {
    // "No department" is everyone without one, not a team anyone can act on.
    if (department === NO_DEPARTMENT) continue;
    const people = teamPeople.get(department)?.size ?? 0;
    if (people < MIN_GROUP + 1) continue;
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    const top = [...counts.values()].sort((a, b) => b - a);
    // Kinds of work only one person in the team does, on enough work to matter (Team coaching's rule).
    const soloKinds = [...(kindPeople.get(department)?.values() ?? [])]
      .filter(who => who.size === 1 && [...who.values()][0] >= REPEAT_MIN_PROMPTS).length;
    let found = false;
    for (const holders of [1, 2]) {
      const share = top.slice(0, holders).reduce((a, b) => a + b, 0) / total;
      if (share >= KEY_PERSON_SHARE) {
        out.push({ department, people, holders, share, soloKinds });
        found = true;
        break;
      }
    }
    // A decided team is still read, by the top two, so its follow-up has a figure to compare.
    if (!found && kept('key_people', department)) {
      out.push({ department, people, holders: 2, share: top.slice(0, 2).reduce((a, b) => a + b, 0) / total, soloKinds });
    }
  }
  return out.sort((a, b) => b.people - a.people || b.share - a.share || a.department.localeCompare(b.department));
}

/**
 * Kinds of work a team now does far quicker than it did: measured minutes a session in the last
 * WINDOW_DAYS against the WINDOW_DAYS that ended EARLIER_ENDS_DAYS ago, in sessions whose main kind
 * of work it was. Time in the tool, so it says the work got quicker, not that less of it was done.
 * Each tool is compared with itself and the hours added up: work that only moved to a tool with
 * shorter sessions has freed nothing.
 */
export function timeFreed(
  now: { rows: PromptRow[]; times: KindTime[] },
  before: { times: KindTime[]; from: number },
  kept: Kept = keepNone,
): TimeFreed[] {
  const timed = (times: KindTime[]) => {
    const by = new Map<string, ByTool>();
    for (const t of times) {
      const key = `${t.department}\u0000${t.taskType}`;
      const tools = by.get(key) ?? {};
      const e = (tools[t.tool] ??= { sessions: 0, minutes: 0 });
      e.sessions += t.sessions;
      e.minutes += t.minutes;
      by.set(key, tools);
    }
    return by;
  };
  const enough = (times: ByTool) => pickTools(times, (_, t) => t.sessions >= FREED_MIN_SESSIONS);
  const sessionsIn = (times: ByTool) => Object.values(times).reduce((a, t) => a + t.sessions, 0);
  const beforeBy = timed(before.times);
  const out: TimeFreed[] = [];
  for (const [key, all] of timed(now.times)) {
    const earlier = beforeBy.get(key);
    if (!earlier) continue;
    const [department, taskType] = key.split('\u0000');
    const isKept = kept(`time_freed:${taskType}`, department);
    const nowByTool = enough(all);
    const pair = likeForLike(enough(earlier), nowByTool, nowByTool);
    const hoursAMonth = pair ? (pair.sessions * (pair.a - pair.b)) / 60 : 0;
    const qualifies = !!pair && pair.b <= pair.a * (1 - FREED_MIN_DROP) && hoursAMonth >= FREED_MIN_HOURS;
    // A decided card stays while the work is still timed, even where no one tool can be compared.
    if (!qualifies && !(isKept && (pair || (sessionsIn(earlier) >= FREED_MIN_SESSIONS && sessionsIn(all) >= FREED_MIN_SESSIONS)))) continue;
    out.push({
      department,
      taskType,
      label: kindLabel(taskType),
      people: new Set(now.rows.filter(r => dept(r) === department && r.task_type === taskType).map(r => r.user_id)).size,
      beforeMinutes: pair?.a ?? null,
      nowMinutes: pair?.b ?? null,
      beforeFrom: before.from,
      sessions: pair?.sessions ?? 0,
      hoursAMonth: Math.max(0, hoursAMonth),
      compared: pair?.tools ?? [],
      onlyIn: onlyTool(pair?.tools, { ...earlier, ...all }),
      nowByTool,
      nowOverall: overallAverage(all)!,
    });
  }
  return out.sort((a, b) => b.hoursAMonth - a.hoursAMonth || a.department.localeCompare(b.department) || a.taskType.localeCompare(b.taskType));
}

/**
 * One formatter per timezone. Building an Intl.DateTimeFormat is slow (it loads the timezone's
 * rules), and building one per prompt made the evenings card most of So What's wait.
 */
const hourFormatters = new Map<string, Intl.DateTimeFormat>();
function hourFormatter(timezone: string): Intl.DateTimeFormat {
  let f = hourFormatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
    hourFormatters.set(timezone, f);
  }
  return f;
}

/** Whether a moment was out of hours in a timezone: a weekday evening or night, or the weekend. */
export function outOfHours(epochS: number, timezone: string): boolean {
  const parts = hourFormatter(timezone).formatToParts(new Date(epochS * 1000));
  const weekday = parts.find(p => p.type === 'weekday')?.value ?? '';
  const hour = Number(parts.find(p => p.type === 'hour')?.value ?? 12);
  return weekday === 'Sat' || weekday === 'Sun' || hour < DAY_STARTS || hour >= DAY_ENDS;
}

/** Every timezone's offset is a whole number of 15 minutes, so a 15-minute slot is all in or all out of hours. */
const SLOT_SECS = 15 * 60;

/** One team's prompts and people over the window, and how many of each were out of hours. */
export interface HoursRow { department: string; prompts: number | string; late: number | string; people: number | string; late_people: number | string }

/** Each team's prompts since `since`, split by the organisation's working hours. */
export async function readHours(vendor: Vendor, since: number, nowS: number, timezone: string): Promise<HoursRow[]> {
  const client = await getTypedClient();
  // The window's 15-minute slots are few enough to work out here, once each, and hand to the
  // database, with the few that a clock running ahead has stamped later than now.
  const slots: number[] = [];
  for (let slot = Math.floor(since / SLOT_SECS); slot * SLOT_SECS <= nowS; slot++) slots.push(slot);
  const ahead = await rawAll<{ slot: number | string }>(client, sql`
    SELECT DISTINCT cm.occurred_at / ${SLOT_SECS}::bigint AS slot ${judgedPrompts(vendor, (slots.at(-1)! + 1) * SLOT_SECS)}
  `);
  const late = [...slots, ...ahead.map(r => n(r.slot))].filter(slot => outOfHours(slot * SLOT_SECS, timezone));
  return rawAll<HoursRow>(client, sql`
    SELECT department, COUNT(*) AS prompts, COUNT(*) FILTER (WHERE late) AS late,
           COUNT(DISTINCT user_id) AS people, COUNT(DISTINCT user_id) FILTER (WHERE late) AS late_people
    FROM (
      SELECT COALESCE(${departmentSql()}, ${NO_DEPARTMENT}) AS department, pc.user_id,
             (cm.occurred_at / ${SLOT_SECS}::bigint) = ANY(string_to_array(${late.join(',')}, ',')::bigint[]) AS late
      ${judgedPrompts(vendor, since)}
    ) p
    GROUP BY department
  `);
}

/** Teams doing far more of their AI work out of hours than the organisation. Counts only, never a person. */
export function evenings(rows: HoursRow[], timezone: string, kept: Kept = keepNone): Evenings[] {
  const total = rows.reduce((a, r) => a + n(r.prompts), 0);
  const orgShare = total > 0 ? rows.reduce((a, r) => a + n(r.late), 0) / total : 0;
  const out: Evenings[] = [];
  for (const r of rows) {
    if (r.department === NO_DEPARTMENT || n(r.people) < EVENING_MIN_PEOPLE || n(r.prompts) < EVENING_MIN_PROMPTS) continue;
    const share = n(r.late) / n(r.prompts);
    const qualifies = share >= EVENING_MIN_SHARE && share >= orgShare * EVENING_TIMES_ORG;
    if (!qualifies && !kept('evenings', r.department)) continue;
    out.push({ department: r.department, people: n(r.people), peopleOutOfHours: n(r.late_people), share, orgShare, timezone });
  }
  return out.sort((a, b) => b.share - a.share || a.department.localeCompare(b.department));
}

/** Everything the page finds on its own. `data` is the window So What already read. */
/** A confirmed new way of working, as read for the rollout finds. */
export interface ConfirmedWay { id: number | string; title: string; confirmed_at: number | string; task_type: string; department: string | null }

/**
 * Rollouts: each confirmed new way of working, and the other teams doing the same kind of work
 * without one. "No department" is not a team, so it is never counted as one, as on the evenings card.
 */
export function rolloutsFrom(confirmed: ConfirmedWay[], rows: PromptRow[], kept: Kept = keepNone): Rollout[] {
  const withOne = new Map<string, Set<string>>();
  for (const c of confirmed) {
    if (dept(c) === NO_DEPARTMENT) continue;
    const set = withOne.get(c.task_type) ?? new Set<string>();
    set.add(dept(c));
    withOne.set(c.task_type, set);
  }
  const rollouts: Rollout[] = [];
  for (const c of confirmed) {
    if (MECHANISM_TASK_TYPES.has(c.task_type)) continue;
    const others = rows.filter(r => r.task_type === c.task_type && dept(r) !== NO_DEPARTMENT && dept(r) !== dept(c)
      && !withOne.get(c.task_type)?.has(dept(r)));
    const teams = new Set(others.map(r => dept(r))).size;
    if (teams === 0 && !kept(`rollout:${n(c.id)}`, dept(c))) continue;
    rollouts.push({
      eventId: n(c.id),
      title: c.title,
      department: dept(c),
      confirmedAt: n(c.confirmed_at),
      taskType: c.task_type,
      label: kindLabel(c.task_type),
      teams,
      people: new Set(others.map(r => r.user_id)).size,
      teamsWithOne: withOne.get(c.task_type)?.size ?? 0,
    });
  }
  return rollouts;
}

export async function getWorkFinds(vendor: Vendor, data: WorkData, kept: Kept = keepNone, nowS = Math.floor(Date.now() / 1000)): Promise<WorkFinds> {
  const since = nowS - WINDOW_DAYS * DAY;
  const client = await getTypedClient();
  const onWorkPulse = sql`${isWorkPulseSurface(sql`cm.surface`, true)} AND ${sql.raw(vendorClause(vendor, 'cm.'))}`;

  const allJobs = standardJobs(await readJobs(vendor, since), data.times, kept);
  // The earlier window for time freed: the WINDOW_DAYS that ended EARLIER_ENDS_DAYS ago.
  const earlierFrom = nowS - (EARLIER_ENDS_DAYS + WINDOW_DAYS) * DAY;
  const earlierUntil = nowS - EARLIER_ENDS_DAYS * DAY;
  const earlier = {
    times: (await readSessionTotals(vendor, earlierFrom, earlierUntil)).times,
    from: earlierFrom,
  };
  // Out of hours is read in the organisation's own timezone (Admin, the one telemetry alerts use).
  const timezone = (await getConfigValue('telemetrySilenceTimezone')) || 'Europe/London';
  const keptOrTop = <T>(xs: T[], isKept: (x: T) => boolean, top: number) =>
    xs.filter((x, i) => i < top || isKept(x));
  const jobs = keptOrTop(allJobs, j => kept(`standard_job:${j.taskType}`, j.department), 2);

  // Each person's first judged prompt ever, and their first meaningful one: the earlier of what
  // is still stored and the dates retention kept before it deleted (lib/pulse/first-dates.ts).
  const firstRows = await rawAll<{ user_id: string; first_at: number | string; first_deep_at: number | string | null }>(client, sql`
    SELECT user_id, MIN(first_at) AS first_at, MIN(first_deep_at) AS first_deep_at FROM (
      SELECT pc.user_id, MIN(cm.occurred_at) AS first_at,
             MIN(CASE WHEN pc.tier >= 2 THEN cm.occurred_at END) AS first_deep_at
      FROM pulse_classifications pc
      ${PC_MESSAGE}
      WHERE pc.classifier_status = 'classified' AND ${onWorkPulse}
      GROUP BY pc.user_id
      UNION ALL
      ${keptFirstDates('work', vendor)}
    ) f GROUP BY user_id
  `);
  const byMonth = new Map<string, Array<{ firstAt: number; firstDeepAt: number | null }>>();
  for (const r of firstRows) {
    const firstAt = n(r.first_at);
    if (firstAt <= 0) continue;
    const list = byMonth.get(monthOf(firstAt)) ?? [];
    list.push({ firstAt, firstDeepAt: r.first_deep_at === null ? null : n(r.first_deep_at) });
    byMonth.set(monthOf(firstAt), list);
  }
  // A month that started before the first dates were complete is left out, never shown wrong.
  const wavesFrom = await firstDatesCompleteFrom('work');
  const waves: Wave[] = measurableWaves([...byMonth.entries()]
    .filter(([, ps]) => ps.length >= WAVE_MIN_PEOPLE)
    .map(([month, ps]) => {
      const weeks = ps.filter(p => p.firstDeepAt !== null).map(p => (p.firstDeepAt! - p.firstAt) / (7 * DAY)).sort((a, b) => a - b);
      const halfway = Math.ceil(ps.length / 2);
      return {
        month,
        people: ps.length,
        reached: weeks.length,
        weeksToHalf: weeks.length >= halfway ? Math.max(0, Math.round(weeks[halfway - 1] * 10) / 10) : null,
      };
    })
    .sort((a, b) => b.month.localeCompare(a.month)), wavesFrom)
    .slice(0, 6);

  // People who have used it and have hardly used it since: fewer than two sessions in 90 days.
  // Everyone who has ever sent a Work Pulse prompt, less those with two or more sessions lately.
  // "Ever" is one index look-up per person (migration 0056), never a read of every prompt
  // ever stored; the recent count reads only the last 90 days.
  const everUsed = (v: 'claude' | 'openai') => sql`EXISTS (
    SELECT 1 FROM cowork_messages cm
    WHERE cm.user_id = u.id AND cm.message_type = 'cowork_user_message'
      AND ${isWorkPulseSurface(sql`cm.surface`, true)} AND ${sql.raw(vendorClause(v, 'cm.'))})`;
  const usedIt = vendor === 'all' ? sql`(${everUsed('claude')} OR ${everUsed('openai')})` : everUsed(vendor);
  const rarelyRows = await rawAll<{ people: number | string }>(client, sql`
    SELECT (SELECT COUNT(*) FROM users u WHERE ${usedIt})
         - (SELECT COUNT(*) FROM (
              SELECT cm.user_id FROM cowork_messages cm
              WHERE cm.occurred_at >= ${nowS - RARELY_USED_DAYS * DAY}
                AND cm.message_type = 'cowork_user_message' AND cm.user_id IS NOT NULL AND ${onWorkPulse}
              GROUP BY cm.user_id
              HAVING COUNT(DISTINCT cm.session_id) >= ${HARDLY_USED_SESSIONS}
            ) recent) AS people
  `);
  const rarelyCount = n(rarelyRows[0]?.people);
  const seatPrice = Number(await getConfigValue('finopsSeatPriceMonthly'));
  const rarelyUsed: RarelyUsed | null = rarelyCount > 0
    ? {
        people: rarelyCount,
        // Never invented: no price set, no cost shown.
        costAMonth: Number.isFinite(seatPrice) && seatPrice > 0 ? rarelyCount * seatPrice : null,
        days: RARELY_USED_DAYS,
      }
    : null;

  // New ways of working a manager confirmed, with the kind of work they were found in.
  const confirmed = await rawAll<ConfirmedWay>(client, sql`
    SELECT pe.id, pe.title, pe.confirmed_at, pc.task_type, ${departmentSql()} AS department
    FROM pulse_events pe
    JOIN cowork_messages cm ON cm.id = pe.cowork_message_id
    JOIN pulse_classifications pc ON pc.cowork_message_id = pe.cowork_message_id
    LEFT JOIN users u ON u.id = pe.user_id
    ${loginJoinSql(sql`pe.user_id`)}
    WHERE pe.event_type = 'capability_creation' AND pe.status = 'confirmed' AND pe.confirmed_at IS NOT NULL
      AND ${onWorkPulse}
    ORDER BY pe.confirmed_at DESC
  `);
  const rollouts = rolloutsFrom(confirmed, data.rows, kept);

  return {
    jobs,
    waves,
    rarelyUsed,
    keyPeople: keptOrTop(keyPeople(data.rows, kept), k => kept('key_people', k.department), 2),
    rollouts: keptOrTop(rollouts.sort((a, b) => b.people - a.people || a.eventId - b.eventId), r => kept(`rollout:${r.eventId}`, r.department), 2),
    timeFreed: keptOrTop(timeFreed(data, earlier, kept), t => kept(`time_freed:${t.taskType}`, t.department), 2),
    evenings: keptOrTop(evenings(await readHours(vendor, since, nowS, timezone), timezone, kept), e => kept('evenings', e.department), 2),
  };
}
