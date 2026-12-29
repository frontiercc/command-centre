// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Governance rollup assembly for the CIO view (Phase 3). Reads ONLY the
 * pre-aggregated weekly tables (never re-scans telemetry). Measured counts
 * are fact; hours/$ are estimates (see lib/usecases/value.ts). Absent weeks
 * are null in the series — an absent week means "not measured", never "quiet".
 *
 * Async Drizzle on Postgres.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { listUseCases } from '@/lib/usecases/queries';
import { weekStarts } from '@/lib/pulse/period';
import {
  computeHoursRecovered, computeDollarsRecovered,
  WORKING_HOURS_PER_YEAR, type BetCalibration,
} from '@/lib/usecases/value';
import { getWindowDistinctUsers, type WeekActivity } from '@/lib/usecases/weeks';
import {
  getUseCaseSessions, getUseCaseHours, getHiddenByWeek, measuredTime, noSessions, secsToHours, sessionTotal, type HiddenWeek, type PlatformSessions, type PlatformHours,
  getUseCaseSessionsThisWeek, getUseCasesWithHiddenActivity, type ProductSessions, type ProductHours,
} from '@/lib/usecases/platform-sessions';
import { openaiShown } from '@/lib/sources/openai-visibility';
import type { WarmView } from '@/lib/kept-figures';

const WEEK = 7 * 86400;
const WINDOW_WEEKS = 13;
const ALL_WORKFLOWS_CAP = 50;

export interface GovernanceBet {
  id: string;
  title: string;
  ownerDisplayName: string | null;
  departments: string[];
  lifecycle: string;
  weeksInLifecycle: number | null;
  /** Completed weeks in a row, up to the last one, with no matching activity (measured weeks only). */
  quietWeeks: number;
  measured: {
    distinctUsers: number; sessions: number; hours: number | null;
    /** Matched sessions per vendor, 13 completed weeks (lib/usecases/platform-sessions.ts); openai null while hidden. */
    platformSessions: PlatformSessions;
    /** Measured hours per vendor over the same sessions; null = not measured (openai also null while hidden). */
    platformHours: PlatformHours;
    /** The same sessions and hours per product (Claude Cowork, Claude Code, Claude Chat, ChatGPT, Codex), which the page shows. */
    productSessions: ProductSessions;
    productHours: ProductHours;
    /** Sessions this week, not yet in the 13 weeks; the lifecycle counts them, so the page says so beside a 0. */
    sessionsThisWeek: number;
    /** ChatGPT and Codex are hidden and this use case had work there, which the stage counts. */
    hiddenActivity: boolean;
  };
  estimated: { hoursRecovered: number };
  series: Array<number | null>;
}

/**
 * Every confirmed, non-strategic use case — the "map" beside the curated
 * strategic bets above. Measured-only: no $ estimate, no owner/departments.
 * Ranked by measuredHours desc with null-measured rows last (a workflow with
 * no measured session time isn't "worse", it's simply unmeasured — but it
 * still sorts after anything with a real number so the ranking reads sensibly).
 */
export interface GovernanceWorkflow {
  id: string;
  title: string;
  lifecycle: string;
  series: Array<number | null>;
  measuredHours: number | null;
  distinctUsers: number;
  /** Matched sessions per vendor, 13 completed weeks; openai null while ChatGPT and Codex are hidden. */
  platformSessions: PlatformSessions;
  /** The same sessions per product, which the page shows. */
  productSessions: ProductSessions;
  /** Sessions this week, not yet in the 13 weeks (see GovernanceBet). */
  sessionsThisWeek: number;
  /** Work in hidden ChatGPT or Codex (see GovernanceBet). */
  hiddenActivity: boolean;
}

export interface GovernanceRollup {
  window: { weeks: number; endsWeekStart: number; label: string };
  headline: { declared: number; adopted: number; piloting: number; atRisk: number; notSeen: number };
  value: {
    hoursRecovered: number;
    dollarsRecovered: number;
    isEstimate: true;
    calibration: { minutesPerSession: number; loadedCompAnnual: number; workingHoursPerYear: number };
  };
  narrative: string;
  bets: GovernanceBet[];
  allWorkflows: GovernanceWorkflow[];
  allWorkflowsTotal: number;
}

async function resolveOwnerName(ownerUserId: string | null): Promise<string | null> {
  if (!ownerUserId) return null;
  const client = await getTypedClient();
  const u = schema.users;
  const rows = await client.select({ display_name: u.display_name, email: u.email }).from(u).where(eq(u.id, ownerUserId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return row.display_name || row.email || null;
}

/** One window week's impact columns (Workflow Impact package) — null across all six means "no measured session that week", not zero. */
type ImpactRow = {
  measured_duration_secs: number | null;
  engaged_secs: number | null;
  tool_error_count: number | null;
  cowork_tool_error_count: number | null;
  edit_reject_count: number | null;
  edit_accept_count: number | null;
  flagged_count: number | null;
};

/** Map the 13 window weeks to sessionCount (present) or null (absent). */
async function buildSeries(useCaseId: string, windowStarts: number[]): Promise<{ series: Array<number | null>; measuredWeeks: WeekActivity[]; impactRows: ImpactRow[] }> {
  const client = await getTypedClient();
  const t = schema.useCaseActivationWeeks;
  const rows = await client
    .select({
      week_start: t.week_start, distinct_users: t.distinct_users, session_count: t.session_count,
      matched_messages: t.matched_messages, latest_tier: t.latest_tier, last_seen_at: t.last_seen_at,
      measured_duration_secs: t.measured_duration_secs, engaged_secs: t.engaged_secs,
      tool_error_count: t.tool_error_count, edit_reject_count: t.edit_reject_count,
      edit_accept_count: t.edit_accept_count, flagged_count: t.flagged_count,
      cowork_tool_error_count: t.cowork_tool_error_count,
    })
    .from(t)
    .where(and(eq(t.use_case_id, useCaseId), inArray(t.week_start, windowStarts)));

  const byWeek = new Map(rows.map(r => [r.week_start, r]));
  const series = windowStarts.map(ws => (byWeek.has(ws) ? byWeek.get(ws)!.session_count : null));
  const measuredWeeks: WeekActivity[] = rows.map(r => ({
    weekStart: r.week_start, distinctUsers: r.distinct_users, sessionCount: r.session_count,
    matchedMessages: r.matched_messages, latestTier: r.latest_tier, lastSeenAt: r.last_seen_at,
  }));
  const impactRows: ImpactRow[] = rows.map(r => ({
    measured_duration_secs: r.measured_duration_secs, engaged_secs: r.engaged_secs,
    tool_error_count: r.tool_error_count, cowork_tool_error_count: r.cowork_tool_error_count,
    edit_reject_count: r.edit_reject_count,
    edit_accept_count: r.edit_accept_count, flagged_count: r.flagged_count,
  }));
  return { series, measuredWeeks, impactRows };
}

/** Σ the given columns across rows; null (never 0) when every row's value for every key is null — "not measured", not "measured zero". */
function sumNullable(rows: Array<Record<string, number | null>>, keys: string[]): number | null {
  let any = false;
  let total = 0;
  for (const r of rows) for (const k of keys) { if (r[k] != null) { any = true; total += Number(r[k]); } }
  return any ? total : null;
}

function formatWindowLabel(endsWeekStart: number): string {
  const end = new Date((endsWeekStart + 6 * 86400) * 1000); // Sunday of the last completed week
  return `Quarter to ${end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

export function buildGovernanceNarrative(bets: GovernanceBet[]): string {
  if (bets.length === 0) return 'No strategic bets have been declared yet.';
  const adopted = bets.filter(b => b.lifecycle === 'adopted');
  const atRisk = bets.filter(b => b.lifecycle === 'at_risk');
  const parts: string[] = [];

  // Adoption concentration by department among adopted bets. "Concentrated"
  // only when the top one or two departments hold more than half of the adopted
  // bets and strictly lead the next; anything else is a spread.
  const deptCounts = new Map<string, number>();
  for (const b of adopted) for (const d of b.departments) deptCounts.set(d, (deptCounts.get(d) ?? 0) + 1);
  const ranked = [...deptCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const count = (i: number) => ranked[i]?.[1] ?? 0;
  const most = (n: number) => n > adopted.length / 2;
  if (adopted.length > 0 && ranked.length > 0) {
    if (ranked.length >= 3 && count(1) > count(2)
      && most(adopted.filter(b => b.departments.includes(ranked[0][0]) || b.departments.includes(ranked[1][0])).length)) {
      parts.push(`Adoption is concentrated in ${ranked[0][0]} and ${ranked[1][0]}.`);
    } else if (count(0) > count(1) && most(count(0))) {
      parts.push(`Adoption is concentrated in ${ranked[0][0]}.`);
    } else if (ranked.length === 1) {
      parts.push(`${count(0)} of ${adopted.length} adopted bets ${count(0) === 1 ? 'is' : 'are'} in ${ranked[0][0]}.`);
    } else {
      parts.push(`Adoption spans ${ranked.length} departments.`);
    }
  } else if (adopted.length > 0) {
    parts.push(`${adopted.length} of ${bets.length} declared ${bets.length === 1 ? 'bet is' : 'bets are'} adopted.`);
  }

  if (atRisk.length > 0) {
    // Quiet time is the run of completed weeks with no matching activity, not
    // the time since the lifecycle changed (that read "quiet for 0 weeks").
    const say = (b: GovernanceBet) => {
      const quiet = b.quietWeeks > 0
        ? `has had no matching activity for ${b.quietWeeks} completed ${b.quietWeeks === 1 ? 'week' : 'weeks'}`
        : 'is at risk';
      return `${b.title} ${quiet}${b.ownerDisplayName ? `, owner ${b.ownerDisplayName}` : ''}`;
    };
    // Every one is named, or the first three and how many more.
    const named = atRisk.slice(0, 3).map(say);
    if (atRisk.length > 3) named.push(`and ${atRisk.length - 3} more`);
    parts.push(`${atRisk.length} at-risk ${atRisk.length === 1 ? 'bet' : 'bets'}: ${named.join('; ')}.`);
  }
  if (parts.length > 0) return parts.join(' ');
  // Nothing adopted or at risk: every bet is piloting or not seen, and the ones nobody is doing are named.
  const notSeen = bets.filter(b => b.lifecycle === 'not_seen').map(b => b.title);
  const piloting = bets.length - notSeen.length;
  const names = notSeen.length > 3 ? [...notSeen.slice(0, 3), `${notSeen.length - 3} more`] : notSeen;
  const stages = [
    piloting > 0 ? `${piloting} piloting` : '',
    notSeen.length > 0 ? `${notSeen.length} not seen (${[names.slice(0, -1).join(', '), names[names.length - 1]].filter(Boolean).join(' and ')})` : '',
  ].filter(Boolean).join(', ');
  return `${bets.length} declared ${bets.length === 1 ? 'bet' : 'bets'}: ${stages}.`;
}

/**
 * Completed weeks in a row, counting back from the last, with a measured zero.
 * An absent week (null) is unmeasured, never quiet, so it ends the run.
 */
export function trailingQuietWeeks(series: Array<number | null>): number {
  let n = 0;
  for (let i = series.length - 1; i >= 0 && series[i] === 0; i--) n++;
  return n;
}

/**
 * The page's figures as a kept view (lib/kept-figures.ts): the same for everyone allowed in, keyed
 * by the settings they depend on, and cleared when a use case changes (lib/usecases/queries.ts).
 */
export async function governanceView(config: { useCasesMinutesSavedPerSession?: string; useCasesLoadedCompAnnual?: string }): Promise<WarmView & { build: () => Promise<GovernanceRollup> }> {
  const cal = {
    minutesPerSession: parseInt(config.useCasesMinutesSavedPerSession || '30', 10) || 30,
    loadedCompAnnual: parseInt(config.useCasesLoadedCompAnnual || '90000', 10) || 90000,
  };
  const shown = await openaiShown();
  return {
    key: `governance:${shown ? 'all' : 'claude'}:${cal.minutesPerSession}:${cal.loadedCompAnnual}`,
    build: () => buildGovernanceRollup(Math.floor(Date.now() / 1000), cal, { openaiShown: shown }),
  };
}

export async function buildGovernanceRollup(
  nowS: number,
  cal: BetCalibration,
  opts: { openaiShown?: boolean } = {},
): Promise<GovernanceRollup> {
  const windowStarts = weekStarts(nowS - WEEK, WINDOW_WEEKS); // 13 completed weeks, ascending
  const endsWeekStart = windowStarts[windowStarts.length - 1];

  // Per-vendor split (Claude / OpenAI), same window and session rules as the
  // register column and the use case page's Workflow Impact panel.
  const shown = opts.openaiShown ?? await openaiShown();
  // Every figure on the page covers the products shown; only the stage counts hidden work (hiddenActivity says so).
  const [sessionCounts, hourCounts, thisWeek, hidden, hiddenWeeks] = await Promise.all([
    getUseCaseSessions(nowS, { openaiShown: shown }),
    getUseCaseHours(nowS, { openaiShown: shown }),
    getUseCaseSessionsThisWeek(nowS, { openaiShown: shown }),
    shown ? Promise.resolve(new Set<string>()) : getUseCasesWithHiddenActivity(nowS),
    shown ? Promise.resolve(new Map<string, Map<number, HiddenWeek>>()) : getHiddenByWeek(windowStarts),
  ]);
  const seriesFor = (id: string, series: Array<number | null>): Array<number | null> =>
    series.map((n, i) => (n === null ? null : Math.max(0, n - (hiddenWeeks.get(id)?.get(windowStarts[i])?.sessions ?? 0))));
  const productSessionsFor = (id: string): ProductSessions =>
    (sessionCounts.get(id) ?? noSessions(shown)).products;
  // The same headline and parts as the use case page's Workflow Impact panel (measuredTime).
  const timeFor = (id: string, rows: ImpactRow[]): { hours: number | null; productHours: ProductHours } => {
    const uc = hourCounts.get(id);
    const { total, unrecorded } = measuredTime(sumNullable(rows, ['measured_duration_secs']), uc?.secs, shown);
    return {
      hours: secsToHours(total),
      productHours: { ...(uc?.products ?? { cowork: null, code: null, chat: null, chatgpt: null, codex: null }), unrecorded: secsToHours(unrecorded) },
    };
  };
  const sessionsFor = (id: string): PlatformSessions =>
    (sessionCounts.get(id) ?? noSessions(shown)).platforms;
  const hoursFor = (id: string): PlatformHours => hourCounts.get(id)?.platforms ?? { claude: null, openai: null };

  const confirmed = await listUseCases({ status: 'confirmed' });
  const betsRaw = confirmed.filter(u => u.strategic === 1);
  const workflowsRaw = confirmed.filter(u => u.strategic !== 1);

  const bets: GovernanceBet[] = await Promise.all(betsRaw.map(async uc => {
    const { series, impactRows } = await buildSeries(uc.id, windowStarts);
    const productSessions = productSessionsFor(uc.id);
    const sessions = sessionTotal(productSessions);
    const distinctUsers = await getWindowDistinctUsers(uc.id, windowStarts, shown);
    const hoursRecovered = computeHoursRecovered(sessions, cal);
    const { hours, productHours } = timeFor(uc.id, impactRows);
    const weeksInLifecycle = uc.lifecycleChangedAt != null
      ? Math.max(0, Math.floor((nowS - uc.lifecycleChangedAt) / WEEK))
      : null;
    return {
      id: uc.id,
      title: uc.title,
      ownerDisplayName: await resolveOwnerName(uc.ownerUserId),
      departments: uc.departments,
      lifecycle: uc.lifecycle,
      weeksInLifecycle,
      quietWeeks: trailingQuietWeeks(series),
      measured: {
        distinctUsers, sessions, hours, platformSessions: sessionsFor(uc.id), platformHours: hoursFor(uc.id),
        productSessions, productHours,
        sessionsThisWeek: thisWeek.get(uc.id) ?? 0,
        hiddenActivity: hidden.has(uc.id),
      },
      estimated: { hoursRecovered },
      series: seriesFor(uc.id, series),
    };
  }));

  const allWorkflowsUnranked: GovernanceWorkflow[] = await Promise.all(workflowsRaw.map(async uc => {
    const { series: allSeries, impactRows } = await buildSeries(uc.id, windowStarts);
    const series = seriesFor(uc.id, allSeries);
    const distinctUsers = await getWindowDistinctUsers(uc.id, windowStarts, shown);
    const measuredHours = timeFor(uc.id, impactRows).hours;
    // frictionCount removed: a raw 13-week count
    // with no rate/baseline invited unsupported conclusions; the weekly
    // friction columns are still collected.
    return {
      id: uc.id, title: uc.title, lifecycle: uc.lifecycle, series, measuredHours, distinctUsers,
      platformSessions: sessionsFor(uc.id),
      productSessions: productSessionsFor(uc.id),
      sessionsThisWeek: thisWeek.get(uc.id) ?? 0,
      hiddenActivity: hidden.has(uc.id),
    };
  }));

  // Ranked measuredHours desc; null-measured rows always sort last (unmeasured
  // isn't "worse" than a genuine low number, but it can't be compared to one).
  const allWorkflowsRanked = [...allWorkflowsUnranked].sort((a, b) => {
    if (a.measuredHours === null && b.measuredHours === null) return 0;
    if (a.measuredHours === null) return 1;
    if (b.measuredHours === null) return -1;
    return b.measuredHours - a.measuredHours;
  });
  const allWorkflowsTotal = allWorkflowsRanked.length;
  const allWorkflows = allWorkflowsRanked.slice(0, ALL_WORKFLOWS_CAP);

  const headline = {
    declared: bets.length,
    adopted: bets.filter(b => b.lifecycle === 'adopted').length,
    piloting: bets.filter(b => b.lifecycle === 'piloting').length,
    atRisk: bets.filter(b => b.lifecycle === 'at_risk').length,
    notSeen: bets.filter(b => b.lifecycle === 'not_seen').length,
  };

  const totalHours = bets.reduce((acc, b) => acc + b.estimated.hoursRecovered, 0);
  const dollarsRecovered = computeDollarsRecovered(totalHours, cal);

  return {
    window: { weeks: WINDOW_WEEKS, endsWeekStart, label: formatWindowLabel(endsWeekStart) },
    headline,
    value: {
      hoursRecovered: totalHours,
      dollarsRecovered,
      isEstimate: true,
      calibration: {
        minutesPerSession: cal.minutesPerSession,
        loadedCompAnnual: cal.loadedCompAnnual,
        workingHoursPerYear: WORKING_HOURS_PER_YEAR,
      },
    },
    narrative: buildGovernanceNarrative(bets),
    bets,
    allWorkflows,
    allWorkflowsTotal,
  };
}
