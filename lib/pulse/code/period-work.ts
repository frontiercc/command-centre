// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Developer Pulse for one period: this week, the last 4 weeks or the last quarter, each against the
 * same length before it, summed from the weekly rows the aggregator already writes. A period still
 * running is set against the same point of the one before, never the whole of it: that one's last
 * week is read up to the hour the current one has reached. One period for the
 * page, as on Work Pulse, instead of a screen mixing 7 days, 30 days and 8 weeks.
 */
import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import type { Vendor } from '@/lib/dashboard/vendor';
import { hasCodexData, pickCodeMetricsSource } from '@/lib/pulse/code/vendor-view';
import type { PulsePeriod } from '@/lib/pulse/period-shape';
import { retentionDays } from '@/lib/finance/months';
import { codeSessionVendorClause } from '@/lib/dashboard/product-sql';
import { codexSpend } from '@/lib/openai/spend';
import { getCodeModelRates, priceModelsJson, priceTokens } from '@/lib/pulse/code/rates';
import { codeUsageIn, readCodeUsage } from '@/lib/pulse/code/usage-daily';
import { isCodexSession, otelMetricsForUsers, EMPTY_OTEL_AGG } from '@/lib/pulse/code/aggregator/scope-metrics';
import { readPastDepartments } from '@/lib/pulse/past-departments';

const WEEK = 7 * 86400;

/** Weeks in each period: this week, four weeks, a quarter. */
const WEEKS: Record<PulsePeriod, number> = { week: 1, month: 4, quarter: 13 };

/** How the page names each period: the switch, a sentence, and what it is set against. */
const WORDS: Record<PulsePeriod, { label: string; during: string; against: string; prior: string }> = {
  week: { label: 'This week', during: 'this week', against: 'the same point last week', prior: 'at this point last week' },
  month: { label: 'Last 4 weeks', during: 'in the last 4 weeks', against: 'the same point in the 4 weeks before', prior: 'at this point in the 4 weeks before' },
  quarter: { label: 'Last quarter', during: 'last quarter', against: 'the quarter before', prior: 'the quarter before' },
};

/** Null before: the same point of the period before can no longer be read, so nothing is compared. */
export interface Compared { now: number; before: number | null }

export interface CodePeriodWork {
  period: PulsePeriod;
  /** Monday starts: the first week read, the comparison included, and the last. */
  window: { priorStart: number; lastWeek: number };
  label: string;
  /** The period in a sentence: 'this week'. */
  during: string;
  /** What it is set against, as a heading and after a figure. */
  against: string;
  prior: string;
  /** Still running, so set against the same point of the period before. */
  part: boolean;
  sessions: Compared;
  commits: Compared;
  prs: Compared;
  engagedSecs: Compared;
  linesAdded: Compared;
  spendUsd: Compared;
  /** Per week across the window, oldest first, for the trend bars. */
  trend: { sessions: number[]; commits: number[]; engagedSecs: number[]; spendUsd: number[] };
  /** Averages over the window: null when nothing was measured. */
  automation: number | null;
  cacheHit: number | null;
  editAcceptance: number | null;
}

interface Row {
  period_start: number | string;
  session_count: number | string | null;
  commit_count: number | string | null;
  pr_count: number | string | null;
  active_time_user_s: number | string | null;
  active_time_cli_s: number | string | null;
  lines_added: number | string | null;
  spend_usd: number | string | null;
  autonomy_ratio: number | string | null;
  cache_hit_ratio: number | string | null;
  edit_accept_count: number | string | null;
  edit_reject_count: number | string | null;
  period_end: number | string | null;
}

function mondayOf(ts: number): number {
  const d = new Date(ts * 1000);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
  return midnight - ((d.getUTCDay() + 6) % 7) * 86400;
}

const n = (v: unknown) => Number(v ?? 0);

interface PeriodOpts {
  scopeType: 'user' | 'function';
  scopeId: string;
  period: PulsePeriod;
  vendor: Vendor;
  nowS: number;
}

/** Null: this figure can't be read exactly at the cut-off, so it is not compared. */
interface PartWeek { sessions: number | null; commits: number | null; prs: number; engagedSecs: number; linesAdded: number; spendUsd: number | null }

/**
 * One past week as far as `until`, counted by when the work was done, exactly as the aggregator counts
 * the week still running (windowSessions in lib/pulse/code/aggregator/hourly.ts): Claude Code by its
 * model calls and prompts, Codex sessions once they have been active, with their commits so far. It can
 * never come to more than the whole week. A session placed by its last activity (Codex, or Claude Code
 * with no model calls) that ran on into a later week is not in this week's stored figures, so those
 * counts are then null. The whole answer is null once retention has started on the week.
 */
async function partWeek(opts: PeriodOpts, codexPresent: boolean, week: number, until: number): Promise<PartWeek | null> {
  if (week < opts.nowS - (await retentionDays('retentionCodeDays')) * 86400) return null;
  const client = await getTypedClient();
  let ids = [opts.scopeId];
  if (opts.scopeType === 'function') {
    // Whoever was in the department that week, as its stored weeks count.
    const past = await readPastDepartments(client);
    ids = past.everIn(opts.scopeId).filter(id => past.countsIn(id, opts.scopeId, week + WEEK));
  }
  if (ids.length === 0 || until <= week) return { sessions: 0, commits: 0, prs: 0, engagedSecs: 0, linesAdded: 0, spendUsd: 0 };
  const vendor = codexPresent ? opts.vendor : 'claude';
  const mine = (column: SQL) => sql`${column} = ANY(${sql.param(ids)}::text[])`;
  const none = Promise.resolve([] as never[]);
  type Call = { session_id: string; model: string; commits: number | string; inp: number | string; outp: number | string; cw: number | string; cr: number | string };
  type Placed = { session_id: string; last_at: number | string; prompts: number | string; actions: number | string; commits: number | string; models_json: string | null };
  // A session belongs to the person on its own row, else to whoever made the calls.
  const [calls, prompted, placed, rates, otel] = await Promise.all([
    vendor === 'openai' ? none : readCodeUsage<Call>(sql`
      SELECT u.session_id, u.model, SUM(u.commit_count) AS commits, SUM(u.input_tokens) AS inp, SUM(u.output_tokens) AS outp,
             SUM(u.cache_creation_tokens) AS cw, SUM(u.cache_read_tokens) AS cr
        FROM (${codeUsageIn(week, until, { nowS: opts.nowS })}) u LEFT JOIN code_session_stats css ON css.session_id = u.session_id
       WHERE u.session_id NOT LIKE 'codex:%' AND ${mine(sql`COALESCE(css.user_id, NULLIF(u.user_id, ''))`)}
       GROUP BY u.session_id, u.model`),
    vendor === 'openai' ? none : rawAll<{ session_id: string }>(client, sql`
      SELECT DISTINCT m.session_id FROM cowork_messages m LEFT JOIN code_session_stats css ON css.session_id = m.session_id
       WHERE m.surface = 'code' AND m.message_type = 'code_user_message' AND m.session_id NOT LIKE 'codex:%'
         AND m.occurred_at >= ${week} AND m.occurred_at < ${until} AND ${mine(sql`COALESCE(css.user_id, m.user_id)`)}`),
    // The sessions placed by their last activity, with what each had done by the cut-off.
    rawAll<Placed>(client, sql`
      SELECT css.session_id, css.last_at, css.models_json,
             (SELECT COUNT(*) FROM cowork_messages m WHERE m.session_id = css.session_id AND m.message_type = 'code_user_message'
                AND m.occurred_at >= ${week} AND m.occurred_at < ${until}) AS prompts,
             (SELECT COUNT(*) FROM codex_actions ca WHERE ca.session_id = css.session_id AND ca.occurred_at >= ${week} AND ca.occurred_at < ${until}) AS actions,
             CASE WHEN css.session_id LIKE 'codex:%'
               THEN (SELECT COALESCE(SUM(ca.commit_count), 0) FROM codex_actions ca WHERE ca.session_id = css.session_id AND ca.occurred_at < ${until})
               ELSE css.commit_count END AS commits
        FROM code_session_stats css
       WHERE ${mine(sql`css.user_id`)} AND css.last_at >= ${week} AND css.first_at < ${until} AND ${sql.raw(codeSessionVendorClause(vendor, 'css.'))}
         AND (css.session_id LIKE 'codex:%' OR NOT EXISTS (SELECT 1 FROM code_assistant_meta cam WHERE cam.session_id = css.session_id))`),
    getCodeModelRates(),
    vendor === 'openai' ? { ...EMPTY_OTEL_AGG } : otelMetricsForUsers(ids, week, until),
  ]);

  const uncalled = new Set(placed.filter(s => !isCodexSession(s)).map(s => s.session_id));
  const claude = new Set([...calls, ...prompted].map(r => r.session_id).filter(id => !uncalled.has(id)));
  let sessions: number | null = claude.size;
  let commits: number | null = calls.reduce((t, c) => t + n(c.commits), 0);
  let spend: number | null = calls.reduce((t, c) => t + (priceTokens(c.model, {
    inputTokens: n(c.inp), outputTokens: n(c.outp), cacheCreationTokens: n(c.cw), cacheReadTokens: n(c.cr),
  }, rates) ?? 0), 0);
  for (const s of placed) {
    const ended = n(s.last_at) < until;
    if (!ended && n(s.prompts) + n(s.actions) === 0) continue; // nothing done in the week before the cut-off
    const ranOn = n(s.last_at) >= week + WEEK;
    const uncalledOpen = !isCodexSession(s) && !ended; // its commits and spend carry no time
    if (sessions !== null) sessions = ranOn ? null : sessions + 1;
    if (commits !== null) commits = ranOn || (uncalledOpen && n(s.commits) > 0) ? null : commits + n(s.commits);
    if (isCodexSession(s) || !s.models_json) continue;
    if (spend !== null) spend = uncalledOpen ? null : spend + (priceModelsJson(s.models_json, rates).costUsd ?? 0);
  }
  if (vendor !== 'claude' && spend !== null) spend += (await codexSpend({ since: week, until, userIds: ids }, rates)).usd ?? 0;
  return { sessions, commits, spendUsd: spend, prs: otel.prCount, linesAdded: otel.linesAdded, engagedSecs: otel.activeTimeUserS + otel.activeTimeCliS };
}

export async function buildCodePeriodWork(opts: PeriodOpts): Promise<CodePeriodWork> {
  const weeks = WEEKS[opts.period];
  const thisWeek = mondayOf(opts.nowS);
  // The quarter is the 13 completed weeks, as on Work Pulse; a week or a month runs to now.
  const lastWeek = opts.period === 'quarter' ? thisWeek - WEEK : thisWeek;
  const start = lastWeek - (weeks - 1) * WEEK;
  const priorStart = start - weeks * WEEK;
  const codexPresent = await hasCodexData();
  const { table, only } = await pickCodeMetricsSource(opts.vendor, codexPresent);

  const client = await getTypedClient();
  const rows = await rawAll<Row>(client, sql`
    SELECT period_start, session_count, commit_count, pr_count, active_time_user_s, active_time_cli_s, lines_added,
           spend_usd, autonomy_ratio, cache_hit_ratio, edit_accept_count, edit_reject_count, period_end
    FROM ${table}
    WHERE granularity = 'week' AND scope_type = ${opts.scopeType} AND scope_id = ${opts.scopeId}
      AND period_start >= ${priorStart} AND period_start <= ${lastWeek}
      ${only}
    ORDER BY period_start
  `);

  const inWindow = rows.filter(r => n(r.period_start) >= start);
  // This week is still running, so the last week of the period before is read only as far as this
  // one's figures go (the hour of the last roll-up), and the weeks before it whole.
  const part = opts.period !== 'quarter';
  const reached = Math.min(opts.nowS, ...rows.filter(r => n(r.period_start) === thisWeek && n(r.period_end) > thisWeek).map(r => n(r.period_end)));
  const samePoint = part ? await partWeek(opts, codexPresent, thisWeek - weeks * WEEK, reached - weeks * WEEK) : null;
  const before = rows.filter(r => n(r.period_start) < start && (!part || n(r.period_start) < thisWeek - weeks * WEEK));
  const sum = (rs: Row[], k: keyof Row) => rs.reduce((t, r) => t + n(r[k]), 0);
  const mean = (rs: Row[], k: keyof Row) => {
    const vs = rs.map(r => r[k]).filter(v => v !== null && v !== undefined).map(n);
    return vs.length === 0 ? null : vs.reduce((a, b) => a + b, 0) / vs.length;
  };

  // One point per week of the window, in order, with the empty weeks present.
  const byWeek = new Map(inWindow.map(r => [n(r.period_start), r]));
  const weekList = Array.from({ length: weeks }, (_, i) => byWeek.get(start + i * WEEK));
  const series = (k: keyof Row) => weekList.map(r => (r ? n(r[k]) : 0));
  // Engaged time is the person's time plus the CLI's, as on the productivity strip.
  const engaged = (rs: Row[]) => sum(rs, 'active_time_user_s') + sum(rs, 'active_time_cli_s');

  const compared = (k: keyof PartWeek, of: (rs: Row[]) => number): Compared =>
    ({ now: of(inWindow), before: !part ? of(before) : samePoint?.[k] == null ? null : of(before) + samePoint[k]! });

  const accept = sum(inWindow, 'edit_accept_count');
  const reject = sum(inWindow, 'edit_reject_count');

  return {
    period: opts.period,
    window: { priorStart, lastWeek },
    ...WORDS[opts.period],
    part,
    sessions: compared('sessions', rs => sum(rs, 'session_count')),
    commits: compared('commits', rs => sum(rs, 'commit_count')),
    prs: compared('prs', rs => sum(rs, 'pr_count')),
    engagedSecs: compared('engagedSecs', engaged),
    linesAdded: compared('linesAdded', rs => sum(rs, 'lines_added')),
    spendUsd: compared('spendUsd', rs => sum(rs, 'spend_usd')),
    trend: {
      sessions: series('session_count'),
      commits: series('commit_count'),
      engagedSecs: weekList.map(r => (r ? n(r.active_time_user_s) + n(r.active_time_cli_s) : 0)),
      spendUsd: series('spend_usd'),
    },
    automation: mean(inWindow, 'autonomy_ratio'),
    cacheHit: mean(inWindow, 'cache_hit_ratio'),
    editAcceptance: accept + reject > 0 ? accept / (accept + reject) : null,
  };
}
