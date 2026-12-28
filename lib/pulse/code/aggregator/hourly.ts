// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stage 2 and the hourly run: figures per scope and window, per-product figures, then the alerts.
import { and, eq, gte, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { getCodeModelRates } from '@/lib/pulse/code/rates';
import { runCodePulseAlerts } from '@/lib/alerts/code-pulse-alerts';
import { weekStart, weekStarts } from '@/lib/pulse/period';
import { windowFigures } from '@/lib/pulse/code/aggregator/window-figures';
import { rawAll } from '@/lib/db/raw';
import { readPastDepartments, type PastDepartments } from '@/lib/pulse/past-departments';
import { withTx } from '@/lib/db/with-tx';
import {
  codexActionCounts, computeScopeMetrics, EMPTY_OTEL_AGG, isCodexSession, type SessionRow,
} from '@/lib/pulse/code/aggregator/scope-metrics';
import { rollupCodeSessionStats } from '@/lib/pulse/code/aggregator/session-rollup';
import {
  ORG_SCOPE_ID, PAST_VENDOR_WEEKS, ROLLING_WINDOW, SEVEN_DAYS, WEEK,
  type CodeMetricGranularity, type CodeVendor, type TypedClient,
} from '@/lib/pulse/code/aggregator/shared';
import { adjusted, storedMetric } from '@/lib/pulse/code/aggregator/kept-row';
import { writeCodeMetrics, type CodeMetric } from '@/lib/pulse/code/aggregator/write-metric';
import { pruneOldPersonMetrics } from '@/lib/pulse/code/aggregator/prune';

export async function runCodeHourlyAggregation(): Promise<void> {
  const client = await getTypedClient();
  console.log('[CodePulse] Running hourly aggregation...');

  // Captured BEFORE the rollup: events ingested while this run executes fall
  // after this mark and are picked up (re-rolled idempotently) next cycle.
  const runStartIso = new Date().toISOString();

  // A production incident: this used to only advance codeAggregatorLastRun
  // on success (at the bottom of this function). A thrown error — e.g. the
  // active_time_cli_s overflow above — meant the scheduler's hourly gate never
  // saw a lastRun and retried the ENTIRE aggregation (including the per-session
  // rollup loop) every single scheduler tick (default 60s) indefinitely. The
  // try/finally guarantees a backoff to the normal hourly cadence regardless of
  // outcome; the error still propagates so the scheduler logs it as before.
  try {
    await runCodeHourlyAggregationInner(client);
  } finally {
    await setConfigValue('codeAggregatorLastRun', runStartIso);
  }
}

async function runCodeHourlyAggregationInner(client: TypedClient): Promise<void> {
  const updated = await rollupCodeSessionStats();
  console.log(`[CodePulse] Session rollup: ${updated} session(s) updated`);

  const now = Math.floor(Date.now() / 1000);
  const rates = await getCodeModelRates();

  // Bound the scan at the SQL level to the start of the prior 30-day window
  // (60 days back). Every window below is a subset of it: the last 30 days,
  // the 30 before, the last 7 days, and the calendar week (whose start is at
  // most 7 days back from `now`), so this single query covers every writer;
  // the JS filters partition the sessions on top of this already-bounded set.
  const rollingPeriodStart = now - ROLLING_WINDOW;
  const priorPeriodStart = rollingPeriodStart - ROLLING_WINDOW;
  const sevenDayPeriodStart = now - SEVEN_DAYS;
  const css = schema.codeSessionStats;
  const allSessions = await client
    .select({
      session_id: css.session_id,
      user_id: css.user_id,
      repo: css.repo,
      user_msg_count: css.user_msg_count,
      tool_use_count: css.tool_use_count,
      error_count: css.error_count,
      commit_count: css.commit_count,
      input_tokens: css.input_tokens,
      output_tokens: css.output_tokens,
      cache_creation_tokens: css.cache_creation_tokens,
      cache_read_tokens: css.cache_read_tokens,
      models_json: css.models_json,
      last_at: css.last_at,
    })
    .from(css)
    .where(gte(css.last_at, priorPeriodStart));

  const figures = windowFigures(client, rates);

  /**
   * Write org/user/team/function scope rows for a given session window.
   * Shared by the rolling (30-day, prior 30-day, 7-day) and weekly
   * (calendar-week) writes so the team/department member-resolution logic
   * exists exactly once. `periodEnd` bounds a window that ends before now
   * (the prior 30 days); omitted, the window runs to now.
   */
  type ScopeFigures = (scopeType: string, scopeId: string, scopeSessions: SessionRow[], memberIds: string[], isOrg: boolean) => Promise<CodeMetric>;
  /** A past week's departments as they were, and those whose stored row stays. */
  type PastWeekDepartments = Pick<ReturnType<PastDepartments['settle']>, 'members' | 'keep'>;
  type AddRow = (row: CodeMetric) => Promise<void>;

  const ownFigures = (periodStart: number, granularity: CodeMetricGranularity, periodEnd?: number): ScopeFigures =>
    async (scopeType, scopeId, scopeSessions, memberIds) => ({
      scopeType, scopeId, periodStart, periodEnd: periodEnd ?? now, granularity,
      metrics: computeScopeMetrics(scopeSessions, rates),
      skillLeverage: await figures.skill(scopeType, memberIds, periodStart, periodEnd),
      otel: await figures.otel(scopeType, memberIds, periodStart, periodEnd),
    });

  async function writeScopes(sessions: SessionRow[], periodStart: number, granularity: CodeMetricGranularity, figuresFor?: ScopeFigures, periodEnd?: number): Promise<void> {
    const rows: CodeMetric[] = [];
    try {
      await addScopes(sessions, figuresFor ?? ownFigures(periodStart, granularity, periodEnd), async (row) => { rows.push(row); });
    } catch (err) {
      await writeCodeMetrics(client, rows).catch(() => {}); // the first error is the one to report
      throw err;
    }
    // Saved together, so a page never reads new people beside an old department.
    // Rows Postgres refuses are saved as far as they go, and the refusal reported.
    try {
      await withTx(client, tx => writeCodeMetrics(tx, rows, true));
    } catch {
      await writeCodeMetrics(client, rows);
    }
  }

  async function addScopes(sessions: SessionRow[], figuresFor: ScopeFigures, add: AddRow, pastWeek?: PastWeekDepartments): Promise<void> {
    const write = async (...scope: Parameters<ScopeFigures>) => add(await figuresFor(...scope));

    // Organisation scope
    const orgUserIds = [...new Set(sessions.map(s => s.user_id).filter((u): u is string => !!u))];
    await write('organisation', ORG_SCOPE_ID, sessions, orgUserIds, true);

    // User scope
    const byPerson = new Map<string, SessionRow[]>(orgUserIds.map(id => [id, []]));
    for (const s of sessions) if (s.user_id) byPerson.get(s.user_id)!.push(s);
    for (const [userId, own] of byPerson) await write('user', userId, own, [userId], false);

    // Team scope (users.team_id)
    const teams = await client
      .selectDistinct({ team_id: schema.users.team_id })
      .from(schema.users)
      .where(isNotNull(schema.users.team_id));
    for (const { team_id } of teams) {
      if (!team_id) continue;
      const memberRows = await client
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.team_id, team_id));
      const memberIds = memberRows.map(r => r.id);
      const memberSet = new Set(memberIds);
      const teamSessions = sessions.filter(s => s.user_id && memberSet.has(s.user_id));
      if (teamSessions.length === 0) continue;
      await write('team', team_id, teamSessions, memberIds, false);
    }

    // Department scope — members come from BOTH resolution paths the Cowork
    // aggregators use: users.department (daily aggregation) and the
    // admin_users.department → linked_cowork_user_id chain (hourly).
    const deptMembers = new Map<string, Set<string>>();
    const addMember = (dept: string, userId: string) => {
      if (!deptMembers.has(dept)) deptMembers.set(dept, new Set());
      deptMembers.get(dept)!.add(userId);
    };
    const usersDeptRows = await client
      .select({ id: schema.users.id, department: schema.users.department })
      .from(schema.users)
      .where(and(isNotNull(schema.users.department), ne(schema.users.department, '')));
    for (const row of usersDeptRows) {
      if (row.department) addMember(row.department, row.id);
    }
    const adminDeptRows = await client
      .select({ id: schema.adminUsers.linked_cowork_user_id, department: schema.adminUsers.department })
      .from(schema.adminUsers)
      .where(and(
        isNotNull(schema.adminUsers.department),
        ne(schema.adminUsers.department, ''),
        isNotNull(schema.adminUsers.linked_cowork_user_id),
      ));
    for (const row of adminDeptRows) {
      if (row.department && row.id) addMember(row.department, row.id);
    }
    for (const [department, memberSet] of pastWeek?.members ?? deptMembers) {
      if (pastWeek?.keep.has(department)) continue;
      const deptSessions = sessions.filter(s => s.user_id && memberSet.has(s.user_id));
      if (deptSessions.length === 0) continue;
      const memberIds = [...memberSet];
      await write('function', department, deptSessions, memberIds, false);
    }
  }

  // A session belongs to a window by its last_at, as everywhere in Developer Pulse.
  const inRolling = (s: { last_at: number }) => s.last_at >= rollingPeriodStart;
  const inPrior = (s: { last_at: number }) => s.last_at >= priorPeriodStart && s.last_at < rollingPeriodStart;
  const inSevenDays = (s: { last_at: number }) => s.last_at >= sevenDayPeriodStart;

  // A window counts only the work done inside it. A Claude Code session that
  // stays open for weeks used to bring every call it ever made into the window
  // its last activity fell in, which overstated 30-day spend and commits.
  // Claude Code sessions are therefore re-summed per window from their model
  // calls (code_assistant_meta) and prompts made inside the window; Codex
  // sessions keep their whole totals and are placed by last_at, as before. So
  // does a Claude Code session with no model calls left at all (retention
  // deletes calls by their own date, the session row by its last activity):
  // its stored totals are all there is.
  const sessionInfo = new Map(allSessions.map(s => [s.session_id, s]));
  const withCalls = new Set((await rawAll<{ session_id: string }>(client, sql`
    SELECT DISTINCT cam.session_id FROM code_assistant_meta cam
    JOIN code_session_stats css ON css.session_id = cam.session_id
    WHERE css.last_at >= ${priorPeriodStart}`)).map(r => r.session_id));
  const wholeTotals = allSessions.filter(s => !isCodexSession(s) && !withCalls.has(s.session_id));
  type ModelTotals = Record<string, { input: number; output: number; cache_creation: number; cache_read: number }>;
  async function windowSessions(start: number, end: number): Promise<SessionRow[]> {
    const calls = await rawAll<{
      session_id: string; model: string | null; user_id: string | null;
      tool_use_count: number | string; error_count: number | string; commit_count: number | string;
      input_tokens: number | string; output_tokens: number | string;
      cache_creation_tokens: number | string; cache_read_tokens: number | string;
    }>(client, sql`
      SELECT session_id, model, MAX(user_id) AS user_id,
             SUM(tool_use_count) AS tool_use_count, SUM(error_count) AS error_count,
             SUM(commit_count) AS commit_count,
             SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
             SUM(cache_creation_tokens) AS cache_creation_tokens, SUM(cache_read_tokens) AS cache_read_tokens
      FROM code_assistant_meta
      WHERE occurred_at >= ${start} AND occurred_at < ${end}
      GROUP BY session_id, model`);
    const prompts = await rawAll<{ session_id: string; user_id: string | null; n: number | string }>(client, sql`
      SELECT session_id, MAX(user_id) AS user_id, COUNT(*) AS n
      FROM cowork_messages
      WHERE surface = 'code' AND message_type = 'code_user_message'
        AND occurred_at >= ${start} AND occurred_at < ${end}
      GROUP BY session_id`);

    const rows = new Map<string, { row: SessionRow; models: ModelTotals }>();
    const rowFor = (sessionId: string, userId: string | null) => {
      let r = rows.get(sessionId);
      if (!r) {
        const info = sessionInfo.get(sessionId);
        r = {
          row: {
            session_id: sessionId, user_id: info?.user_id ?? userId, repo: info?.repo ?? null,
            user_msg_count: 0, tool_use_count: 0, error_count: 0, commit_count: 0,
            input_tokens: 0, output_tokens: 0, cache_creation_tokens: 0, cache_read_tokens: 0,
            models_json: null,
          },
          models: {},
        };
        rows.set(sessionId, r);
      }
      return r;
    };
    for (const c of calls) {
      if (isCodexSession(c)) continue;
      const { row, models } = rowFor(c.session_id, c.user_id);
      const inp = Number(c.input_tokens ?? 0), outp = Number(c.output_tokens ?? 0);
      const cw = Number(c.cache_creation_tokens ?? 0), cr = Number(c.cache_read_tokens ?? 0);
      row.tool_use_count += Number(c.tool_use_count ?? 0);
      row.error_count += Number(c.error_count ?? 0);
      row.commit_count += Number(c.commit_count ?? 0);
      row.input_tokens += inp; row.output_tokens += outp;
      row.cache_creation_tokens += cw; row.cache_read_tokens += cr;
      if (c.model) {
        const m = (models[c.model] ??= { input: 0, output: 0, cache_creation: 0, cache_read: 0 });
        m.input += inp; m.output += outp; m.cache_creation += cw; m.cache_read += cr;
      }
    }
    const whole = new Set(wholeTotals.map(s => s.session_id));
    for (const p of prompts) {
      if (isCodexSession(p) || whole.has(p.session_id)) continue;
      rowFor(p.session_id, p.user_id).row.user_msg_count += Number(p.n ?? 0);
    }
    const claude: SessionRow[] = [...rows.values()].map(({ row, models }) => ({
      ...row, models_json: Object.keys(models).length > 0 ? JSON.stringify(models) : null,
    }));
    const byLastAt = (s: { last_at: number }) => s.last_at >= start && s.last_at < end;
    const codex = allSessions.filter(s => isCodexSession(s) && byLastAt(s));
    return [...claude, ...wholeTotals.filter(byLastAt), ...codex];
  }

  // The last 30 days (the headline figures), the 30 days before them (what
  // they are compared with), and the last 7 days (the weekly readers).
  const windowEnd = now + 1;
  await writeScopes(await windowSessions(rollingPeriodStart, windowEnd), rollingPeriodStart, 'rolling');
  await writeScopes(await windowSessions(priorPeriodStart, rollingPeriodStart), priorPeriodStart, 'rolling_prior', undefined, rollingPeriodStart);
  await writeScopes(await windowSessions(sevenDayPeriodStart, windowEnd), sevenDayPeriodStart, 'rolling_7d');

  // Calendar-week window — upserted, immutable once the week rolls over.
  // Counts only the work done this week, like the windows above.
  const weeklyPeriodStart = weekStart(now);
  await writeScopes(await windowSessions(weeklyPeriodStart, windowEnd), weeklyPeriodStart, 'week');

  // Completed weeks that work has arrived for since the last run (at the least,
  // the week just ended: its last run was up to an hour before midnight) are
  // counted again the same way. Only weeks all still stored (recountWeek below).
  const weeksRunStart = Math.floor(Date.now() / 1000);
  const arrivedSince = Number(await getConfigValue('codeWeeksChangedSince'))
    || Math.floor(Date.parse((await getConfigValue('codeAggregatorLastRun')) || '') / 1000) || 0;
  const retentionDays = Math.max(7, parseInt((await getConfigValue('retentionCodeDays')) || '90', 10));
  const storedFrom = Math.max(priorPeriodStart, now - retentionDays * 86400);
  const lateWeeks = await rawAll<{ week: number | string }>(client, sql`
    SELECT DISTINCT at - (((at / 86400) + 3) % 7) * 86400 - (at % 86400) AS week
    FROM (SELECT occurred_at AS at FROM code_assistant_meta WHERE ingested_at >= ${arrivedSince}
          UNION ALL
          SELECT occurred_at FROM cowork_messages
          WHERE surface = 'code' AND message_type = 'code_user_message' AND ingested_at >= ${arrivedSince}) late
    WHERE at >= ${storedFrom} AND at < ${weeklyPeriodStart}`);
  const past = await readPastDepartments(client, 'both');
  type WeekView = { sessions: SessionRow[]; vendor?: CodeVendor; figuresFor?: ScopeFigures };
  /**
   * Counts a past week again, every view of it saved together with its people,
   * departments and organisation, so they always agree. The week is left as it
   * is when anyone's stored sessions are neither still in it nor resumed since
   * (a session counts where it was last active): retention has taken some.
   * When it is only the organisation's or a department's row that holds more,
   * an account has been erased: that row gains what its people gained.
   */
  async function recountWeek(week: number, views: WeekView[]): Promise<void> {
    const end = week + WEEK;
    const spanning = await client.select({ session_id: css.session_id, user_id: css.user_id }).from(css)
      .where(and(lt(css.first_at, end), gte(css.last_at, end)));
    const plans: Array<{ rows: CodeMetric[]; remove: number[]; vendor?: CodeVendor }> = [];
    for (const { sessions, vendor, figuresFor } of views) {
      const t = vendor ? (schema.codeMetricsVendor as unknown as typeof schema.codeMetrics) : schema.codeMetrics;
      const stored = await client.select().from(t)
        .where(and(eq(t.granularity, 'week'), eq(t.period_start, week), vendor ? eq(schema.codeMetricsVendor.vendor, vendor) : undefined));
      if (stored.length > 0 && week < now - retentionDays * 86400) return;
      const here = new Set(sessions.map(s => s.session_id));
      const later = spanning.filter(s => !here.has(s.session_id) && (!vendor || vendor === 'all' || isCodexSession(s) === (vendor === 'openai')));
      const perPerson = (rows: Array<{ user_id: string | null }>) => {
        const m = new Map<string, number>();
        for (const r of rows) if (r.user_id) m.set(r.user_id, (m.get(r.user_id) ?? 0) + 1);
        return m;
      };
      const counts = perPerson(sessions), resumed = perPerson(later);
      const before = new Map(stored.filter(r => r.scope_type === 'user').map(r => [r.scope_id, storedMetric(r, vendor)]));
      for (const [id, m] of before) if (m.metrics.sessionCount > (counts.get(id) ?? 0) + (resumed.get(id) ?? 0)) return;
      const org = stored.find(r => r.scope_type === 'organisation');
      // Judged on what people held before, so one person's new sessions never hide that another's are gone.
      const nobodys = [...sessions, ...later].filter(s => !s.user_id).length;
      const complete = !org || org.session_count <= nobodys + [...before.values()].reduce((n, m) => n + m.metrics.sessionCount, 0);
      const departments = stored.filter(r => r.scope_type === 'function');
      const settled = past.settle({ start: week, end },
        complete ? counts : new Map([...before].map(([id, m]) => [id, m.metrics.sessionCount])),
        departments.map(r => ({ id: r.id, department: r.scope_id, count: r.session_count, savedAt: r.computed_at })),
        complete ? { resumed, complete } : {});

      const added: CodeMetric[] = [];
      await addScopes(sessions, figuresFor ?? ownFigures(week, 'week', end), async (row) => { added.push(row); }, settled);
      const people = new Map(added.filter(m => m.scopeType === 'user').map(m => [m.scopeId, m]));
      const of = (from: Map<string, CodeMetric>, ids: Iterable<string>) => [...ids].flatMap(id => from.get(id) ?? []);
      const rows = complete ? added : added.filter(m => m.scopeType === 'user' || m.scopeType === 'function');
      if (!complete) rows.push(adjusted(storedMetric(org!, vendor), [...people.values()], [...before.values()]));
      const written = new Set(rows.filter(m => m.scopeType === 'function').map(m => m.scopeId));
      const remove = stored.filter(r => (r.scope_type === 'user' && !counts.has(r.scope_id))
        || (r.scope_type === 'function' && settled.remove.includes(r.id) && !written.has(r.scope_id))).map(r => r.id);
      for (const r of departments.filter(d => settled.keep.has(d.scope_id))) {
        const members = settled.members.get(r.scope_id) ?? new Set<string>();
        const joined = settled.joined.get(r.scope_id);
        const row = adjusted(storedMetric(r, vendor), of(people, members),
          of(before, [...[...members].filter(id => !joined?.has(id)), ...(settled.left.get(r.scope_id) ?? [])]));
        if (row.metrics.sessionCount > 0) rows.push(row); else remove.push(r.id);
      }
      plans.push({ rows: rows.map(m => ({ ...m, periodEnd: end, computedAt: past.readAt })), vendor, remove });
    }
    await withTx(client, async (tx) => {
      for (const { rows, remove, vendor } of plans) {
        const t = vendor ? (schema.codeMetricsVendor as unknown as typeof schema.codeMetrics) : schema.codeMetrics;
        // Locked in the order rows are saved in, those to be removed included.
        await tx.select({ id: t.id }).from(t)
          .where(and(eq(t.granularity, 'week'), eq(t.period_start, week), vendor ? eq(schema.codeMetricsVendor.vendor, vendor) : undefined))
          .orderBy(sql`${t.scope_type} COLLATE "C"`, sql`${t.scope_id} COLLATE "C"`).for('update');
        await writeCodeMetrics(tx, rows, true);
        if (remove.length > 0) await tx.delete(t).where(inArray(t.id, remove));
      }
    });
  }

  const justEnded = weeklyPeriodStart - WEEK;
  const recount = new Set(lateWeeks.map(r => Number(r.week)));
  if (arrivedSince < weeklyPeriodStart) recount.add(justEnded); // settles a move made during it
  for (const week of [...recount].filter(w => w >= storedFrom)) {
    const sessions = await windowSessions(week, week + WEEK);
    if (sessions.length > 0) await recountWeek(week, [{ sessions }]);
  }
  await setConfigValue('codeWeeksChangedSince', String(weeksRunStart - 300));

  // Per-product figures (code_metrics_vendor), once Codex data exists: all
  // products, Claude Code only and Codex only. A Codex session counts its
  // actions, failures and commits from codex_actions; Codex spend and tokens
  // come from its turns, priced from the rates table. Claude Code's telemetry
  // columns are Claude Code's alone, so the Codex view carries none.
  const codexPresent = (await rawAll<{ x: number }>(client, sql`SELECT 1 AS x FROM cowork_messages WHERE source = 'codex' LIMIT 1`)).length > 0;
  if (codexPresent) {
    const counts = await codexActionCounts(client, allSessions.filter(isCodexSession).map(s => s.session_id));
    const augmented: Array<SessionRow & { last_at: number }> = allSessions.map(s => {
      const c = isCodexSession(s) ? counts.get(s.session_id) : undefined;
      return isCodexSession(s)
        ? { ...s, tool_use_count: c?.tools ?? 0, error_count: c?.errors ?? 0, commit_count: c?.commits ?? 0 }
        : s;
    });
    // periodEnd is now for the current windows; a past week (below) passes its end, which also bounds every query.
    const vendorFigures = (vendor: CodeVendor, periodStart: number, granularity: CodeMetricGranularity, periodEnd?: number): ScopeFigures =>
      async (scopeType, scopeId, scopeSessions, memberIds, isOrg) => {
        const row = { scopeType, scopeId, periodStart, periodEnd: periodEnd ?? now, granularity, vendor };
        const base = computeScopeMetrics(scopeSessions, rates);
        const skillLeverage = vendor === 'openai' ? null : await figures.skill(scopeType, memberIds, periodStart, periodEnd);
        if (vendor === 'claude') {
          return { ...row, metrics: base, skillLeverage, otel: await figures.otel(scopeType, memberIds, periodStart, periodEnd) };
        }
        const codex = await figures.codex(scopeType, isOrg ? undefined : memberIds, periodStart, periodEnd);
        const codexUsd = codex.turns === 0 ? 0 : codex.usd;
        if (vendor === 'openai') {
          const m = {
            ...base,
            spendUsd: codexUsd,
            // Input excludes cached tokens, as Claude Code's does; they count in the cache-hit ratio.
            inputTokens: codex.inputTokens,
            outputTokens: codex.outputTokens,
            cacheHitRatio: codex.inputTokens + codex.cachedTokens > 0 ? codex.cachedTokens / (codex.inputTokens + codex.cachedTokens) : null,
          };
          return { ...row, metrics: m, skillLeverage, otel: { ...EMPTY_OTEL_AGG } };
        }
        // All products: Claude Code's figures plus Codex's.
        const claude = scopeSessions.filter(s => !isCodexSession(s));
        const claudeInp = claude.reduce((n, s) => n + s.input_tokens, 0);
        const claudeCr = claude.reduce((n, s) => n + s.cache_read_tokens, 0);
        const cacheDen = claudeInp + claudeCr + codex.inputTokens + codex.cachedTokens;
        const m = {
          ...base,
          spendUsd: base.spendUsd === null && codexUsd === null ? null : (base.spendUsd ?? 0) + (codexUsd ?? 0),
          inputTokens: base.inputTokens + codex.inputTokens,
          outputTokens: base.outputTokens + codex.outputTokens,
          cacheHitRatio: cacheDen > 0 ? (claudeCr + codex.cachedTokens) / cacheDen : null,
        };
        return { ...row, metrics: m, skillLeverage, otel: await figures.otel(scopeType, memberIds, periodStart, periodEnd) };
      };
    for (const vendor of ['all', 'claude', 'openai'] as const) {
      const pick = (rows: typeof augmented) => vendor === 'all' ? rows : rows.filter(s => isCodexSession(s) === (vendor === 'openai'));
      await writeScopes(pick(augmented.filter(inRolling)), rollingPeriodStart, 'rolling', vendorFigures(vendor, rollingPeriodStart, 'rolling'));
      await writeScopes(pick(augmented.filter(inPrior)), priorPeriodStart, 'rolling_prior', vendorFigures(vendor, priorPeriodStart, 'rolling_prior', rollingPeriodStart));
      await writeScopes(pick(augmented.filter(inSevenDays)), sevenDayPeriodStart, 'rolling_7d', vendorFigures(vendor, sevenDayPeriodStart, 'rolling_7d'));
      await writeScopes(pick(augmented.filter(s => s.last_at >= weeklyPeriodStart)), weeklyPeriodStart, 'week', vendorFigures(vendor, weeklyPeriodStart, 'week'));
    }

    // Completed weeks whose sessions changed since the last run (every week
    // the first time) are recounted from the session stats, each bounded to
    // its week: the table only gains a week while this runs with Codex data
    // present, and a week written before a late session (a Codex backfill)
    // arrived would otherwise stay short. Weeks with no changed session are
    // left exactly as they are. Five minutes of overlap, as in Work Pulse.
    const changedSince = Number(await getConfigValue('codeVendorWeeksChangedSince')) || 0;
    const runStart = Math.floor(Date.now() / 1000);
    const pastFrom = weekStarts(weeklyPeriodStart - 1, PAST_VENDOR_WEEKS)[0];
    const lastAtWeek = sql<number | string>`(${css.last_at} - (((${css.last_at} / 86400) + 3) % 7) * 86400 - (${css.last_at} % 86400))`;
    const changedWeeks = (await client
      .selectDistinct({ week: lastAtWeek })
      .from(css)
      .where(and(gte(css.last_at, pastFrom), lt(css.last_at, weeklyPeriodStart), gte(css.computed_at, changedSince))))
      .map(r => Number(r.week));
    if (changedSince < weeklyPeriodStart && !changedWeeks.includes(justEnded)) changedWeeks.push(justEnded);
    changedWeeks.sort((a, b) => b - a);
    for (const week of changedWeeks) {
      const weekEnd = week + WEEK;
      const sessions = await client
        .select({
          session_id: css.session_id, user_id: css.user_id, repo: css.repo,
          user_msg_count: css.user_msg_count, tool_use_count: css.tool_use_count, error_count: css.error_count,
          commit_count: css.commit_count, input_tokens: css.input_tokens, output_tokens: css.output_tokens,
          cache_creation_tokens: css.cache_creation_tokens, cache_read_tokens: css.cache_read_tokens,
          models_json: css.models_json, last_at: css.last_at,
        })
        .from(css)
        .where(and(gte(css.last_at, week), lt(css.last_at, weekEnd)));
      if (sessions.length === 0) continue;
      const weekCounts = await codexActionCounts(client, sessions.filter(isCodexSession).map(s => s.session_id));
      const weekSessions: Array<SessionRow & { last_at: number }> = sessions.map(s => {
        const c = isCodexSession(s) ? weekCounts.get(s.session_id) : undefined;
        return isCodexSession(s)
          ? { ...s, tool_use_count: c?.tools ?? 0, error_count: c?.errors ?? 0, commit_count: c?.commits ?? 0 }
          : s;
      });
      await recountWeek(week, (['all', 'claude', 'openai'] as const).map(vendor => ({
        vendor,
        sessions: vendor === 'all' ? weekSessions : weekSessions.filter(s => isCodexSession(s) === (vendor === 'openai')),
        figuresFor: vendorFigures(vendor, week, 'week', weekEnd),
      })));
    }
    await setConfigValue('codeVendorWeeksChangedSince', String(runStart - 300));
  }

  // Deterministic alert evaluation — runs after rollups so it sees fresh stats
  await runCodePulseAlerts();

  // What this run replaced, once it is two days old.
  await pruneOldPersonMetrics();

  console.log('[CodePulse] Hourly aggregation complete.');
}
