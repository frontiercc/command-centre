// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The copy the retention clean-up takes before it removes anything (lib/retention/cleanup.ts).
 *
 * archiveSources lists every table the clean-up deletes records from, each with the SAME condition
 * the clean-up deletes by: change one and change the other. test/retention-archive-complete-pg.test.ts
 * compares what a run removed with what it uploaded, and fails on a delete with no entry here.
 *
 * Left out on purpose:
 *  - otel_ingested_events (which telemetry has been seen) and otel_cumulative_series (running
 *    totals): bookkeeping, not anyone's record.
 *  - rolling and future-dated rows of the metric tables: worked out again each run. The weekly
 *    history, kept 400 days, is copied.
 *  - alert_checks: a queue of security checks; its words come from the prompt, which is copied.
 *
 * Cleared, not deleted, and not copied either: the names of files attached in a session, and the
 * prompt's words and the AI's explanation of them on an alert that is being kept.
 *
 * The copy comes first and the delete after, so a row that arrives, changes or becomes due in
 * between is not in the first copy (a device with a wrong clock can send old-dated events all day).
 * tablesShort closes most of that gap: it counts what the delete removed from each table, before the
 * delete is made final. Where that is more than was copied, copyLateRows copies the difference, and
 * the delete is undone if the count still falls short. It counts rows, it does not match them, so a row that changed in between goes with its earlier version in the copy,
 * and one missed row can hide behind another that went away by itself. The metric tables are not
 * counted, because most of what goes from them is the rolling figures left out above.
 */
import { and, eq, getTableColumns, getTableName, inArray, isNotNull, isNull, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, type PgColumn, type PgTable } from 'drizzle-orm/pg-core';
import type { ArchiveProvider } from '@/lib/archive/provider';
import { buildArchiveKey, serializeToJsonlGzip, type ArchivedTables, type ArchiveRow } from '@/lib/archive/serializer';
import type { getTypedClient } from '@/lib/db/client';
import { rawAll, type Executes } from '@/lib/db/raw';
import { schema } from '@/lib/db/schema';
import { dayStart } from '@/lib/pulse/code/usage-daily';
import { STRIPPED_MARKER } from '@/lib/retention/marker';

/** Rows read and uploaded at a time, so a table of millions is never held in memory. */
export const ROWS_PER_FILE = 10_000;
/** The same for tables holding prompt text or tool detail, whose rows are far larger. */
export const CONTENT_ROWS_PER_FILE = 2_000;

export interface ArchiveCutoffs {
  mode: 'strip' | 'purge';
  cowork: number;
  code: number;
  chat: number;
  otel: number;
  compliance: number;
  error: number;
  alerts: number;
  /** The weekly history's cut-off. */
  weekly: number;
  /** 'YYYY-MM-DD': these tables keep a date, not a time. */
  analyticsDate: string;
  codeDate: string;
}

export interface ArchiveSource {
  /** Folder and _table name in the archive: the table, plus its product where products have their own periods. */
  name: string;
  table: PgTable;
  where: SQL | undefined;
  cutoff: number;
  /** The column that dates a record, carried across as occurred_at. */
  time: string;
  /** Read in date order, for tables with an index on `time`; the rest are read in key order. */
  byTime: boolean;
  pageSize: number;
}

const dateSeconds = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;

export function archiveSources(c: ArchiveCutoffs): ArchiveSource[] {
  const s = schema;
  const strip = c.mode === 'strip';
  const out: ArchiveSource[] = [];
  const add = (name: string, table: PgTable, time: string, cutoff: number, where: SQL | undefined, opts: { byTime?: boolean; content?: boolean } = {}) =>
    out.push({ name, table, time, cutoff, where, byTime: opts.byTime ?? false, pageSize: opts.content ? CONTENT_ROWS_PER_FILE : ROWS_PER_FILE });
  const indexed = { byTime: true };
  const content = { byTime: true, content: true };

  // ── Records with words in them. Strip mode clears the words and keeps the row, so there only the
  // rows about to lose something are copied: one stripped by an earlier run was copied then. ──
  const m = s.coworkMessages;
  const isCowork = or(eq(m.surface, 'cowork'), isNull(m.surface));
  // The same rows the clean-up changes: the two must agree, or it stops rather than lose something uncopied.
  const hasWords = strip ? or(isNull(m.content_preview), ne(m.content_preview, STRIPPED_MARKER), isNotNull(m.synced_resources)) : undefined;
  add('cowork_messages', m, 'occurred_at', c.cowork, and(lt(m.occurred_at, c.cowork), isCowork, hasWords), content);
  add('cowork_messages_code', m, 'occurred_at', c.code, and(lt(m.occurred_at, c.code), eq(m.surface, 'code'), hasWords), content);
  add('cowork_messages_chat', m, 'occurred_at', c.chat, and(lt(m.occurred_at, c.chat), eq(m.surface, 'chat'), hasWords), content);
  const oe = s.otelEvents;
  add('otel_events', oe, 'occurred_at', c.otel, and(lt(oe.occurred_at, c.otel), strip ? or(isNotNull(oe.tool_input), isNotNull(oe.file_paths)) : undefined), content);
  const ce = s.complianceEvents;
  add('compliance_events', ce, 'occurred_at', c.compliance, and(lt(ce.occurred_at, c.compliance), strip ? or(isNull(ce.content_preview), ne(ce.content_preview, STRIPPED_MARKER)) : undefined), content);
  const ee = s.errorEvents;
  add('error_events', ee, 'occurred_at', c.error, and(lt(ee.occurred_at, c.error), strip ? or(isNotNull(ee.stack_trace), isNotNull(ee.context_json)) : undefined), content);

  // ── Everything below is deleted in both modes, apart from the daily Cowork totals. ──
  add('chat_assistant_meta', s.chatAssistantMeta, 'occurred_at', c.chat, lt(s.chatAssistantMeta.occurred_at, c.chat));

  // ChatGPT on the Cowork window, Codex on the Code window.
  add('openai_replies', s.openaiReplies, 'occurred_at', c.cowork, lt(s.openaiReplies.occurred_at, c.cowork));
  add('codex_actions', s.codexActions, 'occurred_at', c.code, lt(s.codexActions.occurred_at, c.code));
  add('codex_turns', s.codexTurns, 'started_at', c.code, lt(s.codexTurns.started_at, c.code));
  const oc = s.openaiCosts;
  add('openai_costs', oc, 'hour_start', c.cowork, and(ne(oc.product, 'codex'), lt(oc.hour_start, c.cowork)));
  add('openai_costs_codex', oc, 'hour_start', c.code, and(eq(oc.product, 'codex'), lt(oc.hour_start, c.code)));
  add('chatgpt_session_time', s.chatgptSessionTime, 'last_at', c.cowork, lt(s.chatgptSessionTime.last_at, c.cowork));

  const aa = s.agentActions;
  add('agent_actions', aa, 'occurred_at', c.cowork, and(eq(aa.surface, 'cowork'), lt(aa.occurred_at, c.cowork)), content);
  add('agent_actions_code', aa, 'occurred_at', c.code, and(eq(aa.surface, 'code'), lt(aa.occurred_at, c.code)), content);
  add('code_spec_steps', s.codeSpecSteps, 'last_at', c.code, lt(s.codeSpecSteps.last_at, c.code));

  // Claude Code's model calls, metrics and sessions. The daily totals lose every day up to and
  // including the cut-off's own, which the clean-up then builds again from the calls it keeps.
  add('code_assistant_meta', s.codeAssistantMeta, 'occurred_at', c.code, lt(s.codeAssistantMeta.occurred_at, c.code), indexed);
  add('code_usage_daily', s.codeUsageDaily, 'day_start', c.code, sql`${s.codeUsageDaily.day_start} <= ${dayStart(c.code)}`, indexed);
  if (!strip) {
    const ud = s.coworkUsageDaily;
    add('cowork_usage_daily', ud, 'day_start', c.cowork, and(sql`${ud.day_start} <= ${dayStart(c.cowork)}`, inArray(ud.surface, ['cowork', ''])), indexed);
  }
  add('code_otel_metrics', s.codeOtelMetrics, 'occurred_at', c.code, lt(s.codeOtelMetrics.occurred_at, c.code));
  const cc = s.codeSessionClassifications;
  add('code_session_classifications', cc, 'classified_at', c.code,
    sql`EXISTS (SELECT 1 FROM code_session_stats st WHERE st.session_id = ${cc.session_id} AND st.last_at < ${c.code})`);
  add('code_session_stats', s.codeSessionStats, 'last_at', c.code, lt(s.codeSessionStats.last_at, c.code));

  add('github_repo_stats', s.githubRepoStats, 'date', c.code, lt(s.githubRepoStats.date, c.codeDate));
  add('github_user_repo_stats', s.githubUserRepoStats, 'date', c.code, lt(s.githubUserRepoStats.date, c.codeDate));
  add('github_pr_stats', s.githubPrStats, 'closed_at', c.code, lt(s.githubPrStats.closed_at, c.code));

  // Skill and connector use, and what the AI made of the prompts: each product on its own window.
  const products = [['cowork', c.cowork, ''], ['code', c.code, '_code'], ['chat', c.chat, '_chat']] as const;
  const sk = s.coworkSkillInvocations;
  const mc = s.coworkMcpInvocations;
  const uj = s.useCaseSessionJudgements;
  const ro = s.replyOutcomeSessions;
  for (const [surface, cutoff, suffix] of products) {
    add(`cowork_skill_invocations${suffix}`, sk, 'occurred_at', cutoff, and(eq(sk.surface, surface), lt(sk.occurred_at, cutoff)), indexed);
    add(`cowork_mcp_invocations${suffix}`, mc, 'occurred_at', cutoff, and(eq(mc.surface, surface), lt(mc.occurred_at, cutoff)), indexed);

    // Grades go with their prompt, by the prompt's own date. A prompt with no product counts as Cowork.
    const gradedPrompt = (messageId: PgColumn) => sql`EXISTS (SELECT 1 FROM cowork_messages pm WHERE pm.id = ${messageId}
      AND pm.occurred_at < ${cutoff} AND ${surface === 'cowork' ? sql`(pm.surface = 'cowork' OR pm.surface IS NULL)` : sql`pm.surface = ${surface}`})`;
    add(`pulse_classifications${suffix}`, s.pulseClassifications, 'classified_at', cutoff, gradedPrompt(s.pulseClassifications.cowork_message_id));
    add(`pulse_events${suffix}`, s.pulseEvents, 'detected_at', cutoff, gradedPrompt(s.pulseEvents.cowork_message_id));
    add(`pulse_skill_runs${suffix}`, s.pulseSkillRuns, 'ran_at', cutoff, gradedPrompt(s.pulseSkillRuns.cowork_message_id));

    add(`use_case_session_judgements${suffix}`, uj, 'last_event_at', cutoff, and(eq(uj.surface, surface), lt(uj.last_event_at, cutoff)));
    // The clean-up keeps Claude Chat's reply-outcome rows.
    if (surface !== 'chat') add(`reply_outcome_sessions${suffix}`, ro, 'last_at', cutoff, and(eq(ro.surface, surface), lt(ro.last_at, cutoff)));
  }

  // Session descriptions: Claude Chat's on the Chat window, the rest on the Cowork window, and one
  // whose prompts are all gone already by the shorter of the two.
  const sd = s.coworkSessionDescriptions;
  const isChat = sql`EXISTS (SELECT 1 FROM cowork_messages dm WHERE dm.session_id = ${sd.session_id} AND dm.surface = 'chat')`;
  const noPrompts = sql`NOT EXISTS (SELECT 1 FROM cowork_messages dm WHERE dm.session_id = ${sd.session_id})`;
  const shorter = Math.max(c.cowork, c.chat);
  add('cowork_session_descriptions_chat', sd, 'occurred_at', c.chat, and(lt(sd.occurred_at, c.chat), isChat));
  add('cowork_session_descriptions', sd, 'occurred_at', shorter, and(sql`NOT ${isChat}`, or(lt(sd.occurred_at, c.cowork), and(lt(sd.occurred_at, shorter), noPrompts))));

  // Closed alerts only; an open one is never deleted.
  const al = s.alerts;
  add('alerts', al, 'generated_at', c.alerts, and(inArray(al.status, ['resolved', 'dismissed']), lt(al.generated_at, c.alerts)));

  // Kept by date, so the run's time of day is added: it names the file, and a second run that day needs its own.
  add('analytics_snapshots', s.analyticsSnapshots, 'snapshot_date', dateSeconds(c.analyticsDate) + (c.weekly % 86400), lt(s.analyticsSnapshots.snapshot_date, c.analyticsDate));

  // The weekly history, which nothing can work out again once the prompts behind it have gone.
  const cm = s.codeMetrics;
  const cmv = s.codeMetricsVendor;
  const pm = s.pulseMetrics;
  const pmv = s.pulseMetricsVendor;
  add('code_metrics', cm, 'computed_at', c.weekly, and(eq(cm.granularity, 'week'), lt(cm.computed_at, c.weekly)));
  add('code_metrics_vendor', cmv, 'computed_at', c.weekly, and(eq(cmv.granularity, 'week'), lt(cmv.computed_at, c.weekly)));
  add('pulse_metrics', pm, 'computed_at', c.weekly, and(eq(pm.granularity, 'week'), lt(pm.computed_at, c.weekly)));
  add('pulse_metrics_vendor', pmv, 'computed_at', c.weekly, and(eq(pmv.granularity, 'week'), lt(pmv.computed_at, c.weekly)));
  add('use_case_activation_weeks', s.useCaseActivationWeeks, 'week_start', c.weekly, lt(s.useCaseActivationWeeks.week_start, c.weekly));
  add('use_case_week_matches', s.useCaseWeekMatches, 'week_start', c.weekly, lt(s.useCaseWeekMatches.week_start, c.weekly));

  return out;
}

type Client = Awaited<ReturnType<typeof getTypedClient>>;

function primaryKeyOf(table: PgTable): PgColumn[] {
  const { columns, primaryKeys } = getTableConfig(table);
  const own = columns.filter(col => col.primary);
  return own.length > 0 ? own : (primaryKeys[0].columns as PgColumn[]);
}

/** A source's rows, a page at a time. Each page starts after the last row of the one before. */
async function* pagesOf(client: Client, src: ArchiveSource, only?: SQL): AsyncGenerator<Record<string, unknown>[]> {
  const pk = primaryKeyOf(src.table);
  const timeCol = getTableColumns(src.table)[src.time] as PgColumn;
  const order = src.byTime ? [timeCol, ...pk.filter(col => col.name !== timeCol.name)] : pk;
  let after: SQL | undefined;
  for (;;) {
    const page = await client.select().from(src.table).where(and(src.where, only, after)).orderBy(...order).limit(src.pageSize) as Record<string, unknown>[];
    if (page.length > 0) yield page;
    if (page.length < src.pageSize) return;
    const last = page[page.length - 1];
    after = sql`(${sql.join(order, sql`, `)}) > (${sql.join(order.map(col => sql`${last[col.name]}`), sql`, `)})`;
  }
}

/** The record's own date in epoch seconds: a time as stored, or midnight UTC of a 'YYYY-MM-DD'. */
function secondsOf(value: unknown): number | null {
  const n = typeof value === 'string' && value.includes('-') ? dateSeconds(value) : value === null || value === '' ? NaN : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Rows stored this long before the copy began are taken as seen by it: covers clocks that differ and writes still being saved. */
const SETTLE_SECONDS = 3600;

/** One run's copy: what is in the bucket, and what copyLateRows needs to add to it. */
export interface ArchiveCopy {
  tables: ArchivedTables;
  /** Rows of each source that are in the bucket, each counted once. */
  counted: Map<string, number>;
  /** Keys of the copied rows that were stored around or after the start of the copy, by source. */
  recent: Map<string, Set<string>>;
  since: number;
}

const arrivedAt = (table: PgTable): PgColumn | undefined => getTableColumns(table).ingested_at as PgColumn | undefined;
const keyOf = (src: ArchiveSource, row: Record<string, unknown>) => JSON.stringify(primaryKeyOf(src.table).map(col => row[col.name]));

async function copySource(client: Client, provider: Pick<ArchiveProvider, 'upload'>, src: ArchiveSource, copy: ArchiveCopy, lateOnly = false): Promise<number> {
  const done = copy.tables[src.name] ??= { table: getTableName(src.table), rows: 0, files: [] };
  const recent = copy.recent.get(src.name) ?? new Set<string>();
  copy.recent.set(src.name, recent);
  const arrived = arrivedAt(src.table);
  let copied = 0;
  for await (const all of pagesOf(client, src, lateOnly && arrived ? sql`${arrived} >= ${copy.since}` : undefined)) {
    const page = lateOnly && arrived ? all.filter(r => !recent.has(keyOf(src, r))) : all;
    if (page.length === 0) continue;
    const rows: ArchiveRow[] = page.map(r => ({ ...r, occurred_at: secondsOf(r[src.time]) }));
    // The part number carries on from the last file, so no name is used twice in a run.
    const key = buildArchiveKey(src.name, rows, src.cutoff, done.files.length + 1);
    await provider.upload(key, serializeToJsonlGzip(src.name, rows));
    if (arrived) for (const r of page) if (Number(r[arrived.name]) >= copy.since) recent.add(keyOf(src, r));
    done.rows += rows.length;
    done.files.push(key);
    copied += rows.length;
  }
  return copied;
}

/**
 * Uploads every row the clean-up is about to remove and returns what went where. Throws on the
 * first failure, and the clean-up then does not run.
 */
export async function copyRowsDueForRemoval(client: Client, provider: Pick<ArchiveProvider, 'upload'>, cutoffs: ArchiveCutoffs): Promise<ArchiveCopy> {
  const copy: ArchiveCopy = { tables: {}, counted: new Map(), recent: new Map(), since: Math.floor(Date.now() / 1000) - SETTLE_SECONDS };
  for (const src of archiveSources(cutoffs)) copy.counted.set(src.name, await copySource(client, provider, src, copy));
  return copy;
}

/**
 * Adds to the copy the rows of `tables` that came too late for it. Called with the delete done but
 * not yet final, on a connection outside its transaction, which still sees every row the delete
 * removed, words included: so whatever it is about to lose is there to copy, however fast more arrives.
 * A table that does not record when a row was stored is copied again whole.
 */
export async function copyLateRows(client: Client, provider: Pick<ArchiveProvider, 'upload'>, cutoffs: ArchiveCutoffs, copy: ArchiveCopy, tables: string[]): Promise<void> {
  for (const src of archiveSources(cutoffs)) {
    if (!tables.includes(getTableName(src.table))) continue;
    const added = await copySource(client, provider, src, copy, true);
    copy.counted.set(src.name, arrivedAt(src.table) ? (copy.counted.get(src.name) ?? 0) + added : added);
  }
}

/** Tables whose deletes are mostly the rolling figures, which are not copied. */
const NOT_COUNTED = new Set(['code_metrics', 'code_metrics_vendor', 'pulse_metrics', 'pulse_metrics_vendor']);

/** Rows this transaction's connection has deleted from, or stripped in, each table so far, by Postgres's own count. */
export async function tableActivity(tx: Executes): Promise<Map<string, number>> {
  const rows = await rawAll<{ t: string; n: number | string }>(tx, sql`
    SELECT relname AS t, n_tup_del + CASE WHEN relname IN ('cowork_messages', 'otel_events', 'compliance_events', 'error_events') THEN n_tup_upd ELSE 0 END AS n
      FROM pg_stat_xact_user_tables WHERE schemaname = 'public'`);
  return new Map(rows.map(r => [r.t, Number(r.n)]));
}

/** The tables more rows went from than were copied, with both numbers. Several sources can share a table. */
export function tablesShort(copy: ArchiveCopy, before: Map<string, number>, after: Map<string, number>): Array<{ table: string; removed: number; copied: number }> {
  const copied = new Map<string, number>();
  for (const [name, { table }] of Object.entries(copy.tables)) copied.set(table, (copied.get(table) ?? 0) + (copy.counted.get(name) ?? 0));
  return [...copied].filter(([table]) => !NOT_COUNTED.has(table))
    .map(([table, n]) => ({ table, removed: (after.get(table) ?? 0) - (before.get(table) ?? 0), copied: n }))
    .filter(t => t.removed > t.copied);
}
