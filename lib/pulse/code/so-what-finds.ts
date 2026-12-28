// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The choices So what finds on its own, rather than the ones a leader asks about. Each is a move,
 * what it gets, and the proof, read from figures this product already holds.
 *
 *  - A recurring job where the people who mostly do top-tier work finish it far quicker than the
 *    rest, Claude Code compared with Claude Code and Codex with Codex.
 *  - How long each wave of new people took to start handing whole work over.
 *  - People who were given it and have hardly touched it since.
 *  - Teams where one or two people hold all the handed-over work.
 *
 * Time here is MEASURED active time on both sides, never Claude's estimate of how long a job would
 * have taken by hand. The two groups follow the same rule as everything else on the page.
 */
import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { loginJoinSql } from '@/lib/pulse/department-members';
import { codeSessionVendor } from '@/lib/pulse/code/vendor-view';
import { codeSessionVendorClause } from '@/lib/dashboard/product-sql';
import { likeForLike, overallAverage, pickTools, type ByTool } from '@/lib/pulse/like-for-like';
import { keptFirstDates, firstDatesCompleteFrom, measurableWaves } from '@/lib/pulse/first-dates';
import { getCodeWorkTypeDefinitions } from '@/lib/pulse/code/tier-config';
import { codeWorkTypeLabel } from '@/lib/pulse/code/work-type-labels';
import { getConfigValue } from '@/lib/config';
import { DEEP_PERSON_SHARE, HARDLY_USED_SESSIONS, MIN_GROUP, WINDOW_DAYS } from '@/lib/pulse/code/output-groups';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';
import type { Vendor } from '@/lib/dashboard/vendor';

const DAY = 86400;
/** A job needs this many sessions on each side, in one tool, before that tool's timings are worth comparing. */
export const JOB_MIN_SESSIONS = 10;
/** ...and the quicker side has to be at least this much quicker to be worth a move. */
export const JOB_MIN_SAVING = 0.15;
/** How far back a person counts as having been given it and hardly used it since. */
export const RARELY_USED_DAYS = 90;
/** A team where this share of handed-over work sits with one or two people is a key-person risk. */
export const KEY_PERSON_SHARE = 0.6;
/** A wave of joiners smaller than this is not a wave. */
export const WAVE_MIN_PEOPLE = 5;

export interface StandardJob {
  workType: string;
  label: string;
  people: number;
  deepPeople: number;
  /** Measured minutes a session on each side, each tool compared with itself. Null only on a decided
   *  card where the two sides no longer share a tool. */
  deepMinutes: number | null;
  shallowPeople: number;
  shallowSessions: number;
  shallowMinutes: number | null;
  /** Hours a month freed if the slower side worked like the quicker one. */
  hoursAMonth: number;
  /** The tools compared, and the one tool's name when the other did this work too. */
  compared: string[];
  onlyIn: string | null;
  /** The slower side by tool, and its tools together: what a decision's follow-up reads. Only where
   *  there are JOB_MIN_SESSIONS sessions from MIN_GROUP people; null when all together fall short. */
  shallowByTool: ByTool;
  shallowOverall: number | null;
}

export interface Wave {
  /** The month the wave started, as YYYY-MM. */
  month: string;
  people: number;
  /** How many of them now hand whole pieces of work over. */
  reached: number;
  /** Weeks from their first session to half the wave getting there. Null when half never did. */
  weeksToHalf: number | null;
}

export interface RarelyUsed {
  people: number;
  /** What those people cost a month, only where an admin has set a seat price. */
  costAMonth: number | null;
  days: number;
}

export interface KeyPeople {
  department: string;
  people: number;
  /** How many people hold the share below. One or two. */
  holders: number;
  share: number;
}

export interface Finds {
  jobs: StandardJob[];
  waves: Wave[];
  rarelyUsed: RarelyUsed | null;
  keyPeople: KeyPeople[];
}

/** A person's sessions of one kind of work and tier, counted by the database. */
interface SessionRow {
  user_id: string;
  department: string | null;
  tool: 'claude_code' | 'codex';
  work_type: string;
  tier: number | string;
  sessions: number | string;
  /** Sessions with measured time, and that time added up. */
  timed: number | string;
  active_secs: number | string | null;
}

const n = (v: unknown) => Number(v ?? 0);
const NO_DEPARTMENT = 'No department';

function departmentSql(): SQL {
  return sql`COALESCE(NULLIF(au.department, ''), NULLIF(u.department, ''))`;
}

/** The month a timestamp falls in, as YYYY-MM. */
export function monthOf(epochS: number): string {
  return new Date(epochS * 1000).toISOString().slice(0, 7);
}

/**
 * A card a leader has decided on, as its card id and team. A find that has since stopped meeting its
 * rule is still read for these, so the decision can come back with what happened since (as on Work Pulse).
 */
export type Kept = (cardId: string, department: string) => boolean;
const keepNone: Kept = () => false;
/** The team the organisation-wide cards are filed under (EVERYONE in lib/pulse/code/so-what.ts). */
const EVERYONE = 'Everyone';

const TOOL_NAME: Record<SessionRow['tool'], string> = { claude_code: 'Claude Code', codex: 'Codex' };

/**
 * Jobs the people who mostly do top-tier work finish far quicker, worth making the standard way. A
 * Codex session and a Claude Code one are not the same length, so each tool is compared with itself
 * and the hours added up: which tool a group prefers never reads as a better way of working.
 */
export function standardJobs(rows: SessionRow[], deepPeople: Set<string>, labels: Map<string, string | undefined>, kept: Kept = keepNone): StandardJob[] {
  type Side = Record<string, { sessions: number; minutes: number; who: Set<string> }>;
  const by = new Map<string, { deep: Side; shallow: Side }>();
  for (const r of rows) {
    if (n(r.timed) === 0) continue;
    const e = by.get(r.work_type) ?? { deep: {}, shallow: {} };
    const side = deepPeople.has(r.user_id) ? e.deep : e.shallow;
    const s = (side[r.tool] ??= { sessions: 0, minutes: 0, who: new Set<string>() });
    s.sessions += n(r.timed);
    s.minutes += n(r.active_secs) / 60;
    s.who.add(r.user_id);
    by.set(r.work_type, e);
  }
  const people = (side: Side, tools: string[]) => new Set(tools.flatMap(t => [...(side[t]?.who ?? [])])).size;
  const out: StandardJob[] = [];
  for (const [workType, { deep, shallow }] of by) {
    const isKept = kept(`standard_job:${workType}`, EVERYONE);
    const allTools = [...new Set([...Object.keys(deep), ...Object.keys(shallow)])];
    const enough = (side: Side) => pickTools(side, t => side[t].sessions >= JOB_MIN_SESSIONS && side[t].who.size >= MIN_GROUP);
    let pair = likeForLike(enough(deep), enough(shallow), enough(shallow));
    const qualifies = !!pair && pair.a < pair.b * (1 - JOB_MIN_SAVING);
    if (!qualifies) {
      // A decided job is still read while both sides have sessions to time.
      if (!isKept || Object.keys(deep).length === 0 || Object.keys(shallow).length === 0) continue;
      pair ??= likeForLike(deep, shallow, shallow);
    }
    const tools = pair?.tools ?? allTools;
    const deepCount = people(deep, tools);
    const shallowCount = people(shallow, tools);
    out.push({
      workType,
      label: codeWorkTypeLabel(workType, labels.get(workType)),
      people: deepCount + shallowCount,
      deepPeople: deepCount,
      deepMinutes: pair?.a ?? null,
      shallowPeople: shallowCount,
      shallowSessions: pair?.sessions ?? 0,
      shallowMinutes: pair?.b ?? null,
      hoursAMonth: pair ? Math.max(0, (pair.sessions * (pair.b - pair.a)) / 60) : 0,
      compared: pair?.tools ?? [],
      onlyIn: pair?.tools.length === 1 && allTools.length > 1 ? TOOL_NAME[pair.tools[0] as SessionRow['tool']] : null,
      shallowByTool: Object.fromEntries(Object.entries(enough(shallow)).map(([t, v]) => [t, { sessions: v.sessions, minutes: v.minutes }])),
      shallowOverall: Object.values(shallow).reduce((a, s) => a + s.sessions, 0) >= JOB_MIN_SESSIONS && people(shallow, allTools) >= MIN_GROUP
        ? overallAverage(shallow) : null,
    });
  }
  return out.sort((a, b) => b.hoursAMonth - a.hoursAMonth || a.workType.localeCompare(b.workType));
}

/** Teams where one or two people hold most of the handed-over work. */
export function keyPeople(rows: SessionRow[], kept: Kept = keepNone): KeyPeople[] {
  const byTeam = new Map<string, Map<string, number>>();
  const teamPeople = new Map<string, Set<string>>();
  for (const r of rows) {
    const d = r.department || NO_DEPARTMENT;
    if (!teamPeople.has(d)) teamPeople.set(d, new Set());
    teamPeople.get(d)!.add(r.user_id);
    if (n(r.tier) < 2) continue;
    const t = byTeam.get(d) ?? new Map<string, number>();
    t.set(r.user_id, (t.get(r.user_id) ?? 0) + n(r.sessions));
    byTeam.set(d, t);
  }
  const out: KeyPeople[] = [];
  for (const [department, counts] of byTeam) {
    // "No department" is everyone without one, not a team anyone can act on.
    if (department === NO_DEPARTMENT) continue;
    const people = teamPeople.get(department)?.size ?? 0;
    if (people < MIN_GROUP + 1) continue;
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    if (total === 0) continue;
    const top = [...counts.values()].sort((a, b) => b - a);
    let found = false;
    for (const holders of [1, 2]) {
      const share = top.slice(0, holders).reduce((a, b) => a + b, 0) / total;
      if (share >= KEY_PERSON_SHARE) {
        out.push({ department, people, holders, share });
        found = true;
        break;
      }
    }
    // A decided team is still read, by the top two, so its follow-up has a figure to compare.
    if (!found && kept('key_people', department)) {
      out.push({ department, people, holders: 2, share: top.slice(0, 2).reduce((a, b) => a + b, 0) / total });
    }
  }
  return out.sort((a, b) => b.share - a.share || a.department.localeCompare(b.department));
}

/** Everything the page finds on its own. */
export async function getFinds(vendor: Vendor, kept: Kept = keepNone, nowS = Math.floor(Date.now() / 1000)): Promise<Finds> {
  const since = nowS - WINDOW_DAYS * DAY;
  const client = await getTypedClient();

  const rows = await rawAll<SessionRow>(client, sql`
    SELECT csc.user_id, ${departmentSql()} AS department,
           CASE WHEN ${sql.raw(codeSessionVendorClause('openai', 'css.'))} THEN 'codex' ELSE 'claude_code' END AS tool, csc.work_type, csc.tier,
           COUNT(*) AS sessions, COUNT(*) FILTER (WHERE css.active_secs > 0) AS timed,
           SUM(css.active_secs) FILTER (WHERE css.active_secs > 0) AS active_secs
    FROM code_session_classifications csc
    JOIN code_session_stats css ON css.session_id = csc.session_id
    LEFT JOIN users u ON u.id = csc.user_id
    ${loginJoinSql(sql`csc.user_id`)}
    WHERE csc.status = 'classified' AND css.last_at >= ${since}
      AND csc.work_type <> ${AUTOMATED_WORK_TYPE}
      AND ${codeSessionVendor(sql`css.session_id`, vendor)}
    GROUP BY 1, 2, 3, 4, 5
  `);

  // Who hands whole pieces of work over, by the same rule the rest of the page uses.
  const perPerson = new Map<string, { sessions: number; deep: number }>();
  for (const r of rows) {
    const e = perPerson.get(r.user_id) ?? { sessions: 0, deep: 0 };
    e.sessions += n(r.sessions);
    if (n(r.tier) >= 2) e.deep += n(r.sessions);
    perPerson.set(r.user_id, e);
  }
  const deepPeople = new Set(
    [...perPerson.entries()]
      .filter(([, v]) => v.sessions >= HARDLY_USED_SESSIONS && v.deep / v.sessions > DEEP_PERSON_SHARE)
      .map(([id]) => id),
  );

  // Each person's first session ever, and the first one they handed whole work over in: the
  // earlier of what is still stored and the dates retention kept before it deleted
  // (lib/pulse/first-dates.ts).
  const firstRows = await rawAll<{ user_id: string; first_at: number | string; first_deep_at: number | string | null }>(client, sql`
    SELECT user_id, MIN(first_at) AS first_at, MIN(first_deep_at) AS first_deep_at FROM (
      SELECT css.user_id,
             MIN(css.first_at) AS first_at,
             MIN(CASE WHEN csc.tier >= 2 THEN css.first_at END) AS first_deep_at
      FROM code_session_stats css
      LEFT JOIN code_session_classifications csc
        ON csc.session_id = css.session_id AND csc.status = 'classified'
      WHERE ${codeSessionVendor(sql`css.session_id`, vendor)}
      GROUP BY css.user_id
      UNION ALL
      ${keptFirstDates('code', vendor)}
    ) f GROUP BY user_id
  `);

  const byMonth = new Map<string, Array<{ firstAt: number; firstDeepAt: number | null }>>();
  for (const r of firstRows) {
    const firstAt = n(r.first_at);
    if (firstAt <= 0) continue;
    const month = monthOf(firstAt);
    const list = byMonth.get(month) ?? [];
    list.push({ firstAt, firstDeepAt: r.first_deep_at === null ? null : n(r.first_deep_at) });
    byMonth.set(month, list);
  }
  // A month that started before the first dates were complete is left out, never shown wrong.
  const wavesFrom = await firstDatesCompleteFrom('code');
  const waves: Wave[] = measurableWaves([...byMonth.entries()]
    .filter(([, ps]) => ps.length >= WAVE_MIN_PEOPLE)
    .map(([month, ps]) => {
      const weeks = ps
        .filter(p => p.firstDeepAt !== null)
        .map(p => (p.firstDeepAt! - p.firstAt) / (7 * DAY))
        .sort((a, b) => a - b);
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

  // People who were given it and have hardly used it since.
  const rarelyRows = await rawAll<{ people: number | string }>(client, sql`
    SELECT COUNT(*) AS people FROM (
      SELECT css.user_id,
             SUM(CASE WHEN css.last_at >= ${nowS - RARELY_USED_DAYS * DAY} THEN 1 ELSE 0 END) AS recent
      FROM code_session_stats css
      WHERE ${codeSessionVendor(sql`css.session_id`, vendor)}
      GROUP BY css.user_id
    ) q WHERE q.recent < ${HARDLY_USED_SESSIONS}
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

  const labels = await getCodeWorkTypeDefinitions();
  return {
    // Capped at two so recurring jobs cannot fill the page and hide the other kinds of find; a
    // decided one is kept past the cap so its follow-up still appears.
    jobs: standardJobs(rows, deepPeople, labels, kept).filter((j, i) => i < 2 || kept(`standard_job:${j.workType}`, EVERYONE)),
    waves,
    rarelyUsed,
    keyPeople: keyPeople(rows, kept).filter((k, i) => i < 3 || kept('key_people', k.department)),
  };
}
