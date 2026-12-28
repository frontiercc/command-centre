// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The figures Team coaching reads, for a department and for the organisation, from the signals
 * this product already has: the Code session classifier's tiers and kinds of work, and the
 * measured session stats behind them. No model call.
 *
 * A team is a person's department, resolved as everywhere else: the login account's first, then
 * the monitored record's. Windows are the last 30 whole days against the 30 before, which is what
 * the rest of Developer Pulse compares on.
 */
import { sql, type SQL } from 'drizzle-orm';
import { loginJoinSql } from '@/lib/pulse/department-members';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { codeSessionVendor } from '@/lib/pulse/code/vendor-view';
import { getCodeWorkTypeDefinitions } from '@/lib/pulse/code/tier-config';
import { codeWorkTypeLabel } from '@/lib/pulse/code/work-type-labels';
import { getCodeTierNames } from '@/lib/pulse/code/weekly-tiers';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';
import { getConfigValue } from '@/lib/config';
import type { Vendor } from '@/lib/dashboard/vendor';
import type { TierNames } from '@/lib/pulse/tier-names';

const DAY = 86400;
/** Under this many people a team's shares are counted but never turned into a share. */
export const MIN_TEAM_PEOPLE = 3;
/** Someone with fewer sessions than this in the window has hardly used it. */
export const HARDLY_USED_SESSIONS = 2;
/** Someone whose multi-step share is above this is one to learn from. */
export const CHAMPION_SHARE = 0.5;
/** Someone with at least this many sessions is using it properly, whatever they get from it. */
export const STUCK_MIN_SESSIONS = 5;
/** Fewer sessions than this is too few to hold someone up as one to learn from. */
export const CHAMPION_MIN_SESSIONS = STUCK_MIN_SESSIONS;
/** ...and below this share of multi-step work, they are getting little back. */
export const STUCK_SHARE = 0.2;
/** A kind of work repeated at least this many times, by this many people, with no skill behind it. */
export const REPEAT_MIN_SESSIONS = 8;
export const REPEAT_MIN_PEOPLE = 3;
/** Someone whose first session was within this many days is still finding their feet. */
export const NEW_STARTER_DAYS = 42;
/** A session at least this long that committed nothing is worth a look. */
export const LONG_SESSION_SECS = 3600;
/** Below this share of the team's long sessions, there is nothing to say. */
export const LONG_NOTHING_SHARE = 0.25;
/** The team's accepted-edit share this far below the organisation's is worth coaching. */
export const ACCEPTANCE_GAP = 0.1;
/** At most this many people are named as ones to learn from, per team. */
export const CHAMPIONS_PER_TEAM = 3;
/** A kind of work this far from its target, in points, is worth acting on. */
export const TARGET_GAP_PP = 5;

export interface WorkShare { workType: string; label: string; sessions: number; share: number; target: number | null }

export interface TeamFigures {
  department: string;
  people: number;
  sessions: number;
  /** Sessions the classifier put in the top two tiers, as a share; null below MIN_TEAM_PEOPLE. */
  deepShare: number | null;
  priorDeepShare: number | null;
  /** People who have hardly used it in the window, and that as a share. */
  hardlyUsed: number;
  hardlyUsedShare: number | null;
  work: WorkShare[];
  champions: Array<{ userId: string; name: string; sessions: number; deepShare: number }>;
  /** People using it steadily who still get single-step answers nearly every time. */
  stuck: Array<{ userId: string; name: string; sessions: number; deepShare: number }>;
  /** What the by-hand estimate says the team's sessions would have taken, against measured time. */
  freed: { sessions: number; byHandHours: number; aiHours: number; topKind: string | null } | null;
  /** Work several people repeat with no skill behind it: worth codifying once. */
  repeated: Array<{ workType: string; label: string; sessions: number; people: number }>;
  /** People whose first session was recent, with how far they have got so far. */
  newStarters: Array<{ name: string; firstAt: number; sessions: number; deepShare: number }>;
  /** How many there are in all: the list above holds the newest five. */
  newStarterCount: number;
  /** Long sessions that committed nothing: the shape of the task, or the context, is wrong. */
  longNothing: { sessions: number; long: number; share: number } | null;
  /** The team's accepted edits against the organisation's. */
  editAcceptance: { team: number; org: number | null } | null;
  /** The model most of the team's single-step sessions ran on. Spend Review owns what it costs. */
  costlyOnSimple: { model: string; sessions: number } | null;
}

export interface CoachingFigures {
  tierNames: TierNames;
  /** The organisation, as the line a team is read against. */
  org: { people: number; sessions: number; deepShare: number | null; priorDeepShare: number | null; hardlyUsedShare: number | null; work: WorkShare[] };
  teams: TeamFigures[];
  /** The share of sessions an admin intends each kind of work to take, by work type. */
  targets: Record<string, number>;
}

/** The share an admin intends each kind of work to take (config key codeEffortTargets). */
export function parseWorkTargets(raw: string | null | undefined): Record<string, number> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj ?? {})) {
      if (v === null || v === undefined || v === '') continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0 && n <= 100) out[k] = Math.round(n);
    }
    return out;
  } catch {
    return {};
  }
}

/** A person's sessions of one kind of work and tier, in one of the two windows, counted by the database. */
interface Row {
  user_id: string;
  name: string | null;
  department: string | null;
  work_type: string;
  tier: number | string;
  /** Whether this counts the last 30 days, or the 30 before. */
  in_window: boolean;
  sessions: number | string;
  with_skill: number | string;
  /** Sessions with both a by-hand estimate and measured time, and those two added up. */
  estimated: number | string;
  human_minutes: number | string | null;
  estimated_secs: number | string | null;
  /** Long sessions, and those that committed nothing. */
  long: number | string;
  long_nothing: number | string;
}

/** A team's single-step sessions, by the list of models each ran on. */
interface ModelRow { department: string | null; models_json: string | null; sessions: number | string }

const NO_DEPARTMENT = 'No department';
const n = (v: unknown) => Number(v ?? 0);
/** Alphabetical. A session can have no person on record, so either side can be missing. */
const byText = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '');
const sum = (rows: Row[], of: (r: Row) => number | string | null) => rows.reduce((a, r) => a + n(of(r)), 0);

/** A person's department: the login account's first, then the monitored record's. */
function departmentSql(): SQL {
  return sql`COALESCE(NULLIF(au.department, ''), NULLIF(u.department, ''))`;
}

function shares(rows: Row[], targets: Record<string, number>, labels: Map<string, string | undefined>): WorkShare[] {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.work_type, (by.get(r.work_type) ?? 0) + n(r.sessions));
  const total = sum(rows, r => r.sessions);
  return [...by.entries()]
    .map(([workType, sessions]) => ({
      workType,
      label: codeWorkTypeLabel(workType, labels.get(workType)),
      sessions,
      share: total > 0 ? sessions / total : 0,
      target: targets[workType] ?? null,
    }))
    .sort((a, b) => b.sessions - a.sessions || a.workType.localeCompare(b.workType));
}

function peopleFigures(rows: Row[]): {
  people: number; hardlyUsed: number;
  champions: Array<{ userId: string; name: string; sessions: number; deepShare: number }>;
  stuck: Array<{ userId: string; name: string; sessions: number; deepShare: number }>;
} {
  const by = new Map<string, { name: string; sessions: number; deep: number }>();
  for (const r of rows) {
    const e = by.get(r.user_id) ?? { name: r.name ?? r.user_id, sessions: 0, deep: 0 };
    e.sessions += n(r.sessions);
    if (n(r.tier) >= 2) e.deep += n(r.sessions);
    by.set(r.user_id, e);
  }
  const champions = [...by.entries()]
    .filter(([, v]) => v.sessions >= CHAMPION_MIN_SESSIONS && v.deep / v.sessions > CHAMPION_SHARE)
    .sort((a, b) => b[1].deep / b[1].sessions - a[1].deep / a[1].sessions || b[1].sessions - a[1].sessions || byText(a[0], b[0]))
    .slice(0, CHAMPIONS_PER_TEAM)
    .map(([userId, v]) => ({ userId, name: v.name, sessions: v.sessions, deepShare: v.deep / v.sessions }));
  const stuck = [...by.entries()]
    .filter(([, v]) => v.sessions >= STUCK_MIN_SESSIONS && v.deep / v.sessions < STUCK_SHARE)
    .sort((a, b) => b[1].sessions - a[1].sessions || byText(a[0], b[0]))
    .slice(0, CHAMPIONS_PER_TEAM)
    .map(([userId, v]) => ({ userId, name: v.name, sessions: v.sessions, deepShare: v.deep / v.sessions }));
  return {
    people: by.size,
    hardlyUsed: [...by.values()].filter(v => v.sessions < HARDLY_USED_SESSIONS).length,
    champions,
    stuck,
  };
}

/** What the by-hand estimates say a set of sessions would have taken, against measured time. */
function freedFrom(rows: Row[], labels: Map<string, string | undefined>): TeamFigures['freed'] {
  const sessions = sum(rows, r => r.estimated);
  if (sessions === 0) return null;
  const byKind = new Map<string, number>();
  for (const r of rows) if (n(r.estimated) > 0) byKind.set(r.work_type, (byKind.get(r.work_type) ?? 0) + n(r.human_minutes));
  const top = [...byKind.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return {
    sessions,
    byHandHours: sum(rows, r => r.human_minutes) / 60,
    aiHours: sum(rows, r => r.estimated_secs) / 3600,
    topKind: top ? codeWorkTypeLabel(top[0], labels.get(top[0])) : null,
  };
}

/** Kinds of work several people repeat with no skill behind any of those sessions. */
function repeatedWithoutSkill(rows: Row[], labels: Map<string, string | undefined>): TeamFigures['repeated'] {
  const by = new Map<string, { sessions: number; people: Set<string>; withSkill: number }>();
  for (const r of rows) {
    const e = by.get(r.work_type) ?? { sessions: 0, people: new Set<string>(), withSkill: 0 };
    e.sessions += n(r.sessions);
    e.people.add(r.user_id);
    e.withSkill += n(r.with_skill);
    by.set(r.work_type, e);
  }
  return [...by.entries()]
    .filter(([, v]) => v.sessions >= REPEAT_MIN_SESSIONS && v.people.size >= REPEAT_MIN_PEOPLE && v.withSkill === 0)
    .sort((a, b) => b[1].sessions - a[1].sessions || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([workType, v]) => ({ workType, label: codeWorkTypeLabel(workType, labels.get(workType)), sessions: v.sessions, people: v.people.size }));
}

/** People whose very first session was inside NEW_STARTER_DAYS, and how far they have got. */
function newStarters(rows: Row[], firstEver: Map<string, number>, nowS: number, exclude: Set<string> = new Set()): TeamFigures['newStarters'] {
  const by = new Map<string, { name: string; sessions: number; deep: number }>();
  for (const r of rows) {
    // Someone already named as one to learn from is not also someone to pair up.
    if (exclude.has(r.user_id)) continue;
    const first = firstEver.get(r.user_id);
    if (first === undefined || first < nowS - NEW_STARTER_DAYS * DAY) continue;
    const e = by.get(r.user_id) ?? { name: r.name ?? r.user_id, sessions: 0, deep: 0 };
    e.sessions += n(r.sessions);
    if (n(r.tier) >= 2) e.deep += n(r.sessions);
    by.set(r.user_id, e);
  }
  return [...by.entries()]
    .map(([userId, v]) => ({ name: v.name, firstAt: firstEver.get(userId)!, sessions: v.sessions, deepShare: v.sessions > 0 ? v.deep / v.sessions : 0 }))
    .sort((a, b) => b.firstAt - a.firstAt || byText(a.name, b.name));
}

/** Long sessions that committed nothing. Null when the team has no long sessions at all. */
function longNothing(rows: Row[]): TeamFigures['longNothing'] {
  const long = sum(rows, r => r.long);
  if (long === 0) return null;
  const nothing = sum(rows, r => r.long_nothing);
  return { sessions: nothing, long, share: nothing / long };
}

/** The model most of the team's single-step sessions ran on, from the session's own model list. */
function costlyOnSimple(rows: ModelRow[]): TeamFigures['costlyOnSimple'] {
  const by = new Map<string, number>();
  for (const r of rows) {
    let models: string[] = [];
    try {
      const parsed = JSON.parse(r.models_json ?? '[]');
      models = Array.isArray(parsed) ? parsed.map(String) : Object.keys(parsed ?? {});
    } catch { continue; }
    for (const m of models) by.set(m, (by.get(m) ?? 0) + n(r.sessions));
  }
  const top = [...by.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  if (!top || top[1] < 5) return null;
  return { model: top[0], sessions: top[1] };
}

export async function getCoachingFigures(vendor: Vendor, nowS = Math.floor(Date.now() / 1000)): Promise<CoachingFigures> {
  const since = nowS - 30 * DAY;
  const priorSince = nowS - 60 * DAY;
  const client = await getTypedClient();
  const judged = (from: number) => sql`
    FROM code_session_classifications csc
    JOIN code_session_stats css ON css.session_id = csc.session_id
    LEFT JOIN users u ON u.id = csc.user_id
    ${loginJoinSql(sql`csc.user_id`)}
    WHERE csc.status = 'classified' AND css.last_at >= ${from}
      AND ${codeSessionVendor(sql`css.session_id`, vendor)}`;
  const estimated = sql`csc.human_minutes_likely IS NOT NULL AND css.active_secs > 0`;
  const long = sql`css.active_secs >= ${LONG_SESSION_SECS}`;
  // A Codex session's commits are in its own actions (codex_actions): Claude Code's telemetry, which
  // fills commit_count, never sees them. The same counts the per-product figures and the classifier use.
  const commits = sql`CASE WHEN css.session_id LIKE 'codex:%'
    THEN (SELECT COALESCE(SUM(ca.commit_count), 0) FROM codex_actions ca WHERE ca.session_id = css.session_id)
    ELSE COALESCE(css.commit_count, 0) END`;
  // The database adds the sessions up; the sessions themselves never reach the Hub.
  const rows = await rawAll<Row>(client, sql`
    SELECT csc.user_id, COALESCE(NULLIF(au.display_name, ''), u.display_name, u.email) AS name, ${departmentSql()} AS department,
           csc.work_type, csc.tier, css.last_at >= ${since} AS in_window, COUNT(*) AS sessions,
           COUNT(*) FILTER (WHERE BTRIM(css.skills_json, E' \\t\\r\\n') NOT IN ('', '[]', '{}')) AS with_skill,
           COUNT(*) FILTER (WHERE ${estimated}) AS estimated,
           SUM(csc.human_minutes_likely) FILTER (WHERE ${estimated}) AS human_minutes,
           SUM(css.active_secs) FILTER (WHERE ${estimated}) AS estimated_secs,
           COUNT(*) FILTER (WHERE ${long}) AS long,
           COUNT(*) FILTER (WHERE CASE WHEN ${long} THEN (${commits}) = 0 ELSE FALSE END) AS long_nothing
    ${judged(priorSince)}
    GROUP BY 1, 2, 3, 4, 5, 6
  `);
  const modelRows = await rawAll<ModelRow>(client, sql`
    SELECT ${departmentSql()} AS department, css.models_json, COUNT(*) AS sessions
    ${judged(since)} AND csc.tier = 1 AND csc.work_type <> ${AUTOMATED_WORK_TYPE}
    GROUP BY 1, 2
  `);

  // When each person's very first session was, so the plan can spot new starters.
  const firstRows = await rawAll<{ user_id: string; first_at: number | string }>(client, sql`
    SELECT user_id, MIN(first_at) AS first_at FROM code_session_stats
    WHERE ${codeSessionVendor(sql`session_id`, vendor)}
    GROUP BY user_id
  `);
  const firstEver = new Map(firstRows.map(r => [r.user_id, n(r.first_at)]));

  // Accepted and rejected edits, from the weekly rows the aggregator already writes.
  const editRows = await rawAll<{ user_id: string; accepted: number | string | null; rejected: number | string | null }>(client, sql`
    SELECT scope_id AS user_id, SUM(edit_accept_count) AS accepted, SUM(edit_reject_count) AS rejected
    FROM code_metrics
    WHERE granularity = 'week' AND scope_type = 'user' AND period_start >= ${since}
    GROUP BY scope_id
  `);
  const edits = new Map(editRows.map(r => [r.user_id, { accepted: n(r.accepted), rejected: n(r.rejected) }]));
  const acceptanceOf = (ids: Set<string>): number | null => {
    let a = 0, rj = 0;
    for (const id of ids) { const e = edits.get(id); if (e) { a += e.accepted; rj += e.rejected; } }
    return a + rj > 0 ? a / (a + rj) : null;
  };

  // Automated runs are scripts, not people's work: every figure here, the kinds of work included,
  // reads only the sessions people ran themselves.
  const inWindowAll = rows.filter(r => r.in_window);
  const inWindow = inWindowAll.filter(r => r.work_type !== AUTOMATED_WORK_TYPE);
  const before = rows.filter(r => !r.in_window && r.work_type !== AUTOMATED_WORK_TYPE);
  const labels = await getCodeWorkTypeDefinitions();
  const targets = parseWorkTargets(await getConfigValue('codeEffortTargets'));
  const tierNames = await getCodeTierNames();

  const deepShare = (rs: Row[], people: number) =>
    rs.length === 0 || people < MIN_TEAM_PEOPLE ? null : sum(rs.filter(r => n(r.tier) >= 2), r => r.sessions) / sum(rs, r => r.sessions);

  const byTeam = new Map<string, Row[]>();
  const byTeamBefore = new Map<string, Row[]>();
  for (const r of inWindowAll) {
    const d = r.department || NO_DEPARTMENT;
    if (r.work_type !== AUTOMATED_WORK_TYPE) { const list = byTeam.get(d); if (list) list.push(r); else byTeam.set(d, [r]); }
    else if (!byTeam.has(d)) byTeam.set(d, []);
  }
  for (const r of before) {
    const d = r.department || NO_DEPARTMENT;
    const list = byTeamBefore.get(d);
    if (list) list.push(r); else byTeamBefore.set(d, [r]);
  }

  // "No department" is everyone without one yet, not a team: it is left out of the team lists, as on
  // Departments, while those people still count in the organisation's figures.
  const teams: TeamFigures[] = [...byTeam.entries()].filter(([department]) => department !== NO_DEPARTMENT).map(([department, rs]) => {
    const p = peopleFigures(rs);
    const priorRows = byTeamBefore.get(department) ?? [];
    const priorPeople = new Set(priorRows.map(r => r.user_id)).size;
    return {
      department,
      people: p.people,
      sessions: sum(rs, r => r.sessions),
      deepShare: deepShare(rs, p.people),
      priorDeepShare: deepShare(priorRows, priorPeople),
      hardlyUsed: p.hardlyUsed,
      hardlyUsedShare: p.people >= MIN_TEAM_PEOPLE ? p.hardlyUsed / p.people : null,
      work: shares(rs, targets, labels),
      champions: p.champions,
      stuck: p.stuck,
      freed: freedFrom(rs, labels),
      repeated: repeatedWithoutSkill(rs, labels),
      // Counted before the list is cut, someone to learn from included: they started too.
      newStarters: newStarters(rs, firstEver, nowS, new Set(p.champions.map(c => c.userId))).slice(0, 5),
      newStarterCount: newStarters(rs, firstEver, nowS).length,
      longNothing: longNothing(rs),
      editAcceptance: (() => {
        // Edit decisions come from Claude Code's telemetry alone; Codex sends none.
        if (vendor === 'openai') return null;
        const team = acceptanceOf(new Set(rs.map(r => r.user_id)));
        return team === null ? null : { team, org: acceptanceOf(new Set(inWindow.map(r => r.user_id))) };
      })(),
      costlyOnSimple: costlyOnSimple(modelRows.filter(r => (r.department || NO_DEPARTMENT) === department)),
    };
  }).sort((a, b) => b.sessions - a.sessions || a.department.localeCompare(b.department));

  const orgPeople = peopleFigures(inWindow);
  const orgBeforePeople = new Set(before.map(r => r.user_id)).size;
  return {
    tierNames,
    org: {
      people: orgPeople.people,
      sessions: sum(inWindow, r => r.sessions),
      deepShare: deepShare(inWindow, orgPeople.people),
      priorDeepShare: deepShare(before, orgBeforePeople),
      hardlyUsedShare: orgPeople.people > 0 ? orgPeople.hardlyUsed / orgPeople.people : null,
      work: shares(inWindow, targets, labels),
    },
    teams,
    targets,
  };
}
