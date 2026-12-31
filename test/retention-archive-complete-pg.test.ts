// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// With archiving on, every record the clean-up removes must first be in an
// uploaded file. These tests seed every table the clean-up touches, photograph
// the database before and after a run, and compare what went with what was
// uploaded, so a table nobody thought of still fails here.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { PgTable } from 'drizzle-orm/pg-core';
import { createTestDatabase } from './helpers/db';

vi.setConfig({ testTimeout: 120_000 });

const uploads: Array<{ key: string; data: Buffer }> = [];
let failOn: string | null = null;
let failWith: Error | null = null;
let onUpload: (() => Promise<void>) | null = null;
vi.mock('@/lib/archive/factory', () => ({
  createProvider: vi.fn(async () => ({
    upload: vi.fn(async (key: string, data: Buffer) => {
      await onUpload?.();
      if (failWith) throw failWith;
      if (failOn && key.includes(failOn)) throw new Error('bucket unreachable');
      uploads.push({ key, data });
    }),
  })),
}));

/** Tables the clean-up removes rows from without a copy: bookkeeping and figures worked out again each run. */
const NOT_COPIED = ['otel_ingested_events', 'otel_cumulative_series', 'alert_checks'];

const NOW = Math.floor(Date.UTC(2026, 5, 15, 12, 0, 0) / 1000);
const daysAgo = (d: number) => NOW - d * 86400;
const dateAgo = (d: number) => new Date(daysAgo(d) * 1000).toISOString().slice(0, 10);
const midnight = (s: number) => s - (s % 86400);

type Row = Record<string, unknown>;
const dataFiles = () => uploads.filter(u => !u.key.includes('/manifests/'));
const linesOf = (u: { data: Buffer }): Row[] => gunzipSync(u.data).toString('utf-8').trim().split('\n').map(l => JSON.parse(l));
const tableOf = (key: string) => key.split('/')[1];
const manifests = () => uploads.filter(u => u.key.includes('/manifests/')).map(u => JSON.parse(u.data.toString('utf-8')));

const AGES = [5, 40, 60, 120, 500];
const SURFACES = ['cowork', 'code', 'chat'] as const;

let sql: Awaited<ReturnType<typeof createTestDatabase>>['sql'];
let cleanup: () => Promise<void>;

async function db() {
  const { getTypedClient } = await import('@/lib/db/client');
  const { schema } = await import('@/lib/db/schema');
  return { client: await getTypedClient(), schema };
}

async function seedEverything() {
  const { client, schema: s } = await db();
  // Gathered first and written one table at a time, in the order the tables first appear.
  const waiting = new Map<PgTable, Row[]>();
  const add = <T extends PgTable>(table: T, row: T['$inferInsert']) => { waiting.set(table, [...(waiting.get(table) ?? []), row as Row]); };
  const u = { user_id: 'u1' };
  add(s.useCases, { id: 'uc1', title: 'Weekly report' } as never);
  add(s.pulseSkills, { id: 1, skill_name: 'skill', author_user_id: 'u1', first_seen_at: daysAgo(600), last_seen_at: NOW } as never);

  for (const age of AGES) {
    const at = daysAgo(age);
    // Prompts and what hangs off them, on every surface (and one with none, which counts as Cowork).
    for (const surface of [...SURFACES, null]) {
      const id = `${surface ?? 'none'}-${age}`;
      add(s.coworkMessages, { id, session_id: `s-${id}`, ...u, message_type: 'cowork_user_message', surface, source: 'otel', content_full: `words ${id}`, content_preview: `words ${id}`, occurred_at: at });
      add(s.pulseClassifications, { cowork_message_id: id, ...u, tier: 2, task_type: 'analysis', classifier_confidence: 0.9, classifier_model: 'm', classified_at: at });
      add(s.pulseEvents, { cowork_message_id: id, ...u, event_type: 'capability', title: 't', detected_at: at });
      add(s.pulseSkillRuns, { skill_id: 1, cowork_message_id: id, ...u, ran_at: at });
      add(s.alertChecks, { id: `check-${id}`, message_id: id, ...u, kind: 'pii', surface: surface ?? 'cowork', payload: '{}', created_at: at });
      add(s.coworkSessionDescriptions, { session_id: `s-${id}`, ...u, description: 'd', occurred_at: at, generated_at: at });
    }
    // Its words cleared by an earlier version, which left the names of the files linked in it.
    for (const surface of SURFACES) add(s.coworkMessages, { id: `linked-${surface}-${age}`, session_id: `l-${surface}-${age}`, ...u, message_type: 'cowork_user_message', surface, source: 'otel', content_preview: '[Content removed — retention policy]', synced_resources: '[{"name":"Payroll.xlsx"}]', occurred_at: at });
    // A description whose prompts are all gone.
    add(s.coworkSessionDescriptions, { session_id: `gone-${age}`, ...u, description: 'd', occurred_at: at, generated_at: at });
    for (const surface of SURFACES) {
      const id = `${surface}-${age}`;
      add(s.useCaseSessionJudgements, { session_id: `j-${id}`, surface, ...u, candidate_key: 'k', first_event_at: at, last_event_at: at, judged_at: at });
      add(s.replyOutcomeSessions, { session_id: `r-${id}`, surface, ...u, last_at: at, status: 'done', judged_at: at });
      add(s.coworkSkillInvocations, { id: `sk-${id}`, ...u, session_id: 'x', skill_name: 'docx', occurred_at: at, surface });
      add(s.coworkMcpInvocations, { id: `mc-${id}`, ...u, session_id: 'x', mcp_server: 'crm', mcp_tool: 'read', occurred_at: at, surface });
      add(s.agentActions, { id: `aa-${id}`, ...u, surface, source: 'otel', session_id: 'x', occurred_at: at, tool_name: 'Bash', outcome: 'succeeded' });
      add(s.coworkUsageDaily, { session_id: `ud-${id}`, day_start: midnight(at), ...u, surface, calls: 1, first_at: at, last_at: at });
    }
    add(s.codeAssistantMeta, { id: `cam-${age}`, ...u, session_id: `c-${age}`, model: 'm', input_tokens: 1, occurred_at: at });
    add(s.codeUsageDaily, { session_id: `c-${age}`, day_start: midnight(at), ...u, model: 'm', calls: 1, first_at: at, last_at: at });
    add(s.codeOtelMetrics, { id: `com-${age}`, ...u, metric_name: 'lines', value: 1, occurred_at: at });
    add(s.codeSessionStats, { session_id: `c-${age}`, ...u, first_at: at, last_at: at, computed_at: at });
    add(s.codeSessionClassifications, { session_id: `c-${age}`, ...u, work_type: 'feature', tier: 2, confidence: 0.9, classifier_model: 'm', classified_at: NOW });
    add(s.codeSpecSteps, { ...u, session_id: `c-${age}`, product: 'claude', approach: 'a', step: 'plan', first_at: at, last_at: at });
    add(s.githubRepoStats, { repo: 'o/r', date: dateAgo(age), commit_count: 1, synced_at: at });
    add(s.githubUserRepoStats, { ...u, repo: 'o/r', date: dateAgo(age), commit_count: 1, synced_at: at });
    add(s.githubPrStats, { repo: 'o/r', pr_number: age, created_at: at, closed_at: at, synced_at: at });
    add(s.otelEvents, { id: `oe-${age}`, ...u, tool_name: 'Read', tool_input: { a: 1 }, occurred_at: at });
    add(s.complianceEvents, { id: `ce-${age}`, ...u, event_type: 'e', surface: 'chat', content_preview: 'words', occurred_at: at });
    add(s.errorEvents, { occurred_at: at, severity: 'error', source: `seed-${age}`, message: 'm', stack_trace: 'st' });
    add(s.chatAssistantMeta, { id: `cm-${age}`, conversation_id: 'c', ...u, occurred_at: at });
    add(s.openaiReplies, { id: `or-${age}`, ...u, session_id: 'g', source: 'chatgpt_chat', occurred_at: at });
    add(s.codexActions, { id: `xa-${age}`, ...u, session_id: 'g', occurred_at: at });
    add(s.codexTurns, { id: `xt-${age}`, ...u, session_id: 'g', started_at: at });
    for (const product of ['chatgpt', 'codex']) add(s.openaiCosts, { id: `oc-${product}-${age}`, ...u, hour_start: at, product, billed_in: 'usd' });
    add(s.chatgptSessionTime, { session_id: `g-${age}`, ...u, source: 'chatgpt_chat', first_at: at, last_at: at, computed_at: at });
    for (const status of ['open', 'resolved', 'dismissed']) add(s.alerts, { id: `al-${status}-${age}`, ...u, alert_type: 'anomaly', severity: 'high', title: 't', explanation: 'e', status, generated_at: at });
    add(s.analyticsSnapshots, { id: `an-${age}`, ...u, snapshot_date: dateAgo(age), messages_sent: 1 });
    add(s.useCaseActivationWeeks, { use_case_id: 'uc1', week_start: midnight(at) });
    add(s.useCaseWeekMatches, { use_case_id: 'uc1', week_start: midnight(at), ...u, session_id: `w-${age}` });
    add(s.otelIngestedEvents, { event_key: `k-${age}`, received_at: at });
    add(s.otelCumulativeSeries, { series_key: `k-${age}`, last_time: at, value: 1, updated_at: at });
    const metric = (granularity: string) => ({ scope_type: 'user', scope_id: 'u1', period_start: at - (granularity === 'week' ? 7 : 30) * 86400, period_end: at, computed_at: at, granularity });
    for (const g of ['rolling', 'week']) {
      add(s.codeMetrics, metric(g));
      add(s.pulseMetrics, metric(g));
      add(s.codeMetricsVendor, { ...metric(g), vendor: 'claude' });
      add(s.pulseMetricsVendor, { ...metric(g), vendor: 'claude' });
    }
  }
  for (const [table, rows] of waiting) await client.insert(table).values(rows as never);
}

/** Every row of every table, by table then primary key. */
async function photograph(): Promise<{ rows: Map<string, Map<string, Row>>; pk: Map<string, string[]> }> {
  const pk = new Map<string, string[]>();
  for (const r of await sql.all(`
    SELECT c.table_name AS t, k.column_name AS c FROM information_schema.table_constraints c
      JOIN information_schema.key_column_usage k ON k.constraint_name = c.constraint_name AND k.table_schema = c.table_schema
     WHERE c.constraint_type = 'PRIMARY KEY' AND c.table_schema = 'public' ORDER BY 1, k.ordinal_position`) as Array<{ t: string; c: string }>) {
    pk.set(r.t, [...(pk.get(r.t) ?? []), r.c]);
  }
  const rows = new Map([...pk.keys()].map(t => [t, new Map<string, Row>()]));
  const all = await sql.all([...pk.keys()].map(t => `SELECT '${t}' AS t, to_jsonb(x)::text AS j FROM "${t}" x`).join(' UNION ALL ')) as Array<{ t: string; j: string }>;
  for (const { t, j } of all) {
    const r = JSON.parse(j) as Row;
    rows.get(t)!.set(pk.get(t)!.map(c => String(r[c])).join('|'), r);
  }
  return { rows, pk };
}

/** The table a file's rows came from: its name without the product suffix. */
const baseTable = (name: string, pk: Map<string, string[]>) => (pk.has(name) ? name : name.replace(/_(code|chat|codex)$/, ''));

async function configure(mode: 'strip' | 'purge') {
  const cfg = await import('@/lib/config');
  for (const [k, v] of Object.entries({
    retentionMode: mode, archiveEnabled: 'true', archiveProvider: 's3', archiveBucket: 'b', archiveRegion: 'eu-west-2',
    retentionCoworkDays: '90', retentionCodeDays: '30', retentionChatDays: '45',
  })) await cfg.setConfigValue(k as Parameters<typeof cfg.setConfigValue>[0], v);
}

async function run(beforeDelete?: () => Promise<boolean>) {
  const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
  return runRetentionCleanup({ beforeDelete });
}

// One database for the file, made on the real clock: its name carries the time it was made, and
// another run's sweep drops databases whose name says they are old.
let emptyEveryTable = '';
beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
const tables = await sql.all(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`) as Array<{ t: string }>;
  // Far quicker than TRUNCATE for nearly empty tables; the replica role leaves foreign keys unchecked meanwhile.
  emptyEveryTable = `BEGIN; SET LOCAL session_replication_role = replica; ${tables.map(r => `DELETE FROM "${r.t}";`).join(' ')} COMMIT;`;
}, 120_000);
afterAll(async () => { await cleanup(); }, 120_000);
beforeEach(async () => {
  uploads.length = 0;
  failOn = null;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  await sql.exec(emptyEveryTable);
  const { client, schema } = await db();
  await client.insert(schema.users).values({ id: 'u1', email: 'u1@example.com', first_seen_at: daysAgo(600), last_seen_at: NOW });
}, 120_000);
afterEach(() => { vi.useRealTimers(); });

describe('the archive holds every record the clean-up removes', () => {
  for (const mode of ['purge', 'strip'] as const) {
    it(`${mode} mode: what went is exactly what was uploaded`, async () => {
      await configure(mode);
      await seedEverything();
      const before = await photograph();
      const result = await run();
      expect(result.archive_error).toBeUndefined();
      const after = await photograph();

      const uploaded = new Map<string, Set<string>>();
      for (const f of dataFiles()) {
        const t = baseTable(tableOf(f.key), before.pk);
        const cols = before.pk.get(t)!;
        const set = uploaded.get(t) ?? new Set<string>();
        for (const r of linesOf(f)) {
          const id = cols.map(c => String(r[c])).join('|');
          expect(set.has(id), `${t} ${id} uploaded twice`).toBe(false);
          set.add(id);
        }
        uploaded.set(t, set);
      }

      const stripped = ['cowork_messages', 'otel_events', 'compliance_events', 'error_events'];
      const removed = new Set<string>();
      for (const [t, rows] of before.rows) {
        const went = [...rows].filter(([id, r]) => {
          const now = after.rows.get(t)!.get(id);
          if (!now) return true;
          return stripped.includes(t) && JSON.stringify(now) !== JSON.stringify(r);
        });
        if (went.length === 0) { expect(uploaded.get(t), `${t} was copied but nothing went`).toBeUndefined(); continue; }
        removed.add(t);
        if (NOT_COPIED.includes(t)) { expect(uploaded.has(t)).toBe(false); continue; }
        // Short-lived snapshots are worked out again each run; only the weekly history is copied.
        const kept = /_metrics(_vendor)?$/.test(t) && t !== 'code_otel_metrics' ? went.filter(([, r]) => r.granularity === 'week') : went;
        expect([...(uploaded.get(t) ?? [])].sort(), t).toEqual(kept.map(([id]) => id).sort());
      }

      // The seed reached every table the clean-up deletes from.
      const seeded = [
        'cowork_messages', 'otel_events', 'compliance_events', 'error_events', 'chat_assistant_meta', 'openai_replies', 'codex_actions',
        'codex_turns', 'openai_costs', 'chatgpt_session_time', 'agent_actions', 'code_spec_steps', 'code_assistant_meta', 'code_usage_daily',
        'code_otel_metrics', 'code_session_stats', 'code_session_classifications', 'cowork_skill_invocations', 'cowork_mcp_invocations',
        'pulse_classifications', 'pulse_events', 'pulse_skill_runs', 'use_case_session_judgements', 'reply_outcome_sessions',
        'cowork_session_descriptions', 'alerts', 'analytics_snapshots', 'github_repo_stats', 'github_user_repo_stats', 'github_pr_stats',
        'code_metrics', 'code_metrics_vendor', 'pulse_metrics', 'pulse_metrics_vendor', 'use_case_activation_weeks', 'use_case_week_matches',
        ...NOT_COPIED, ...(mode === 'purge' ? ['cowork_usage_daily'] : []),
      ];
      expect([...removed].sort()).toEqual([...seeded].sort());

      // Words are copied before they are removed.
      const prompts = dataFiles().filter(f => tableOf(f.key) === 'cowork_messages').flatMap(linesOf);
      expect(prompts.find(p => p.id === 'cowork-120')).toMatchObject({ content_full: 'words cowork-120', occurred_at: daysAgo(120) });

      // The manifest names every file and the rows in each table, and the result adds up to the same.
      const [manifest] = manifests();
      const { version } = JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf-8'));
      expect(manifest).toMatchObject({ mode, ccc_version: version, retention_policy: { cowork_days: 90, code_days: 30, chat_days: 45, alerts_days: 90, analytics_days: 365, weekly_history_days: 400 } });
      const listed = Object.values(manifest.tables as Record<string, { files: string[] }>).flatMap(t => t.files);
      expect(listed.sort()).toEqual(dataFiles().map(f => f.key).sort());
      let total = 0;
      for (const [name, t] of Object.entries(manifest.tables as Record<string, { rows: number; files: string[] }>)) {
        const rows = dataFiles().filter(f => tableOf(f.key) === name).flatMap(linesOf).length;
        expect(t.rows, name).toBe(rows);
        total += rows;
      }
      expect(result.archived).toMatchObject({ total_rows: total, files: dataFiles().length });
    });
  }

  it('every table named in a delete in the clean-up is either copied or listed as left out', async () => {
    const src = readFileSync(path.resolve(__dirname, '../lib/retention/cleanup.ts'), 'utf-8');
    const alias = new Map([...src.matchAll(/const (\w+) = schema\.(\w+);/g)].map(m => [m[1], m[2]]));
    const deleted = new Set([...src.matchAll(/\.delete\((?:schema\.)?(\w+)\)/g)].map(m => alias.get(m[1]) ?? m[1]));
    expect(deleted.size).toBeGreaterThan(30);
    const { archiveSources } = await import('@/lib/retention/archive');
    const { getTableName } = await import('drizzle-orm');
    const { schema } = await db();
    const copied = new Set(archiveSources({ mode: 'purge', cowork: 1, code: 1, chat: 1, otel: 1, compliance: 1, error: 1, alerts: 1, analyticsDate: '2026-01-01', codeDate: '2026-01-01', weekly: 1 }).map(s => getTableName(s.table)));
    const missing = [...deleted].map(d => getTableName((schema as unknown as Record<string, Parameters<typeof getTableName>[0]>)[d]))
      .filter(t => !copied.has(t) && !NOT_COPIED.includes(t));
    expect(missing).toEqual([]);
  });
});

describe('several runs and several files', () => {
  it('a second run on the same day keeps both files', async () => {
    await configure('purge');
    const { client, schema } = await db();
    const add = (id: string, hours: number) => client.insert(schema.coworkMessages).values({ id, session_id: 's', user_id: 'u1', message_type: 'cowork_user_message', surface: 'cowork', source: 'otel', content_full: id, content_preview: id, occurred_at: daysAgo(90) + hours * 3600 });
    await add('first', -1);
    await add('second', 1);
    await run();
    vi.setSystemTime((NOW + 2 * 3600) * 1000);
    await run();
    const files = dataFiles().filter(f => tableOf(f.key) === 'cowork_messages');
    expect(files).toHaveLength(2);
    expect(new Set(files.map(f => f.key)).size).toBe(2);
    expect(files.map(f => linesOf(f).map(r => r.id))).toEqual([['first'], ['second']]);
    expect(files[0].key).toMatch(/_to_2026-03-17T12-00-00Z_part-0001\.jsonl\.gz$/);
    expect(new Set(uploads.map(u => u.key)).size).toBe(uploads.length);
  });

  it('strip mode copies a row once: a later run does not copy it again without its words', async () => {
    await configure('strip');
    await seedEverything();
    await run();
    uploads.length = 0;
    vi.setSystemTime((NOW + 3600) * 1000);
    const result = await run();
    for (const t of ['cowork_messages', 'cowork_messages_code', 'cowork_messages_chat', 'otel_events', 'compliance_events', 'error_events']) {
      expect(dataFiles().filter(f => tableOf(f.key) === t), t).toEqual([]);
    }
    expect(result.archived?.cowork_rows).toBe(0);
  });

  it('a big table goes up as several numbered files, each row once, even when every row has the same time', async () => {
    await configure('purge');
    const { ROWS_PER_FILE, CONTENT_ROWS_PER_FILE } = await import('@/lib/retention/archive');
    const n = ROWS_PER_FILE + 5;
    const m = CONTENT_ROWS_PER_FILE * 2 + 5;
    await sql.run(`INSERT INTO code_assistant_meta (id, user_id, session_id, occurred_at) SELECT 'c' || g, 'u1', 's', ${daysAgo(50)} FROM generate_series(1, ${n}) g`);
    await sql.run(`INSERT INTO otel_events (id, user_id, occurred_at) SELECT 'o' || g, 'u1', ${daysAgo(50)} FROM generate_series(1, ${m}) g`);
    const result = await run();
    expect(result.archive_error).toBeUndefined();
    for (const [t, count, files] of [['code_assistant_meta', n, 2], ['otel_events', m, 3]] as const) {
      const got = dataFiles().filter(f => tableOf(f.key) === t);
      expect(got).toHaveLength(files);
      expect(new Set(got.map(f => f.key)).size).toBe(files);
      expect(new Set(got.flatMap(linesOf).map(r => r.id)).size).toBe(count);
      expect(got.flatMap(linesOf)).toHaveLength(count);
    }
  });

  it('a row whose date cannot be read is copied, and does not stop the run', async () => {
    await configure('purge');
    const { client, schema } = await db();
    await client.insert(schema.analyticsSnapshots).values({ id: 'odd', user_id: 'u1', snapshot_date: '' });
    const result = await run();
    expect(result.archive_error).toBeUndefined();
    const [file] = dataFiles().filter(f => tableOf(f.key) === 'analytics_snapshots');
    expect(linesOf(file)).toEqual([expect.objectContaining({ id: 'odd', occurred_at: null, occurred_at_iso: null })]);
  });
});

describe('nothing is deleted unless everything was copied', () => {
  async function expectUntouched(before: Awaited<ReturnType<typeof photograph>>) {
    const after = await photograph();
    for (const [t, rows] of before.rows) {
      // The failure itself is recorded.
      if (t === 'config' || t === 'error_events') continue;
      expect([...after.rows.get(t)!], t).toEqual([...rows]);
    }
    const errors = after.rows.get('error_events')!;
    for (const [id, r] of before.rows.get('error_events')!) expect(errors.get(id)).toEqual(r);
  }

  it('when the first table, the last table or the manifest cannot be written', async () => {
    await configure('purge');
    await seedEverything();
    const before = await photograph();
    for (const at of ['/cowork_messages/', '/use_case_week_matches/', '/manifests/']) {
      failOn = at;
      expect((await run()).archive_error, at).toContain('bucket unreachable');
      await expectUntouched(before);
    }
  }, 120_000);

  const late = (id: string, extra: Row = {}) => ({ id, session_id: 's', user_id: 'u1', message_type: 'cowork_user_message', surface: 'chat', source: 'compliance', content_full: `words ${id}`, content_preview: id, occurred_at: daysAgo(50), ingested_at: NOW, ...extra });
  const copiesOf = (folder: string) => dataFiles().filter(f => tableOf(f.key) === folder).flatMap(linesOf);

  for (const mode of ['purge', 'strip'] as const) {
    it(`${mode} mode: records that arrive or become due after the copy are copied before the delete is final`, async () => {
      await configure(mode);
      await seedEverything();
      const { client, schema } = await db();
      // Stored just before the copy began, so it is in the first copy and must not be copied twice.
      await client.insert(schema.coworkMessages).values(late('just-before'));
      const result = await run(async () => {
        await client.insert(schema.coworkMessages).values(late('late'));
        await sql.run(`UPDATE alerts SET status = 'resolved' WHERE id = 'al-open-500'`);
        // Each upload from here on lets one more old-dated prompt in, as a device with a wrong clock would.
        let n = 0;
        onUpload = async () => { await client.insert(schema.coworkMessages).values(late(`during-${n++}`)); };
        return true;
      });
      onUpload = null;
      expect(result.archive_error).toBeUndefined();

      const prompts = copiesOf('cowork_messages_chat');
      expect(prompts.filter(r => r.id === 'late')).toEqual([expect.objectContaining({ content_full: 'words late' })]);
      expect(prompts.filter(r => r.id === 'just-before')).toHaveLength(1);
      expect(copiesOf('alerts').map(r => r.id)).toContain('al-open-500');
      expect(new Set(uploads.map(u => u.key)).size).toBe(uploads.length);

      // Those gone, or stripped, are in the archive; those that came during the late copy are still here with their words.
      const left = await sql.all(`SELECT id, content_full FROM cowork_messages WHERE occurred_at < ${daysAgo(45)} AND surface = 'chat'`) as Array<{ id: string; content_full: string | null }>;
      expect(left.filter(r => r.content_full !== null).every(r => r.id.startsWith('during-'))).toBe(true);
      expect(await sql.get(`SELECT count(*)::int AS n FROM alerts WHERE id = 'al-open-500'`)).toEqual({ n: 0 });

      // The last manifest lists every file and matches the result.
      const manifest = manifests().at(-1);
      expect(manifests()).toHaveLength(2);
      expect((Object.values(manifest.tables) as Array<{ files: string[] }>).flatMap(t => t.files).sort()).toEqual(dataFiles().map(f => f.key).sort());
      expect(result.archived).toMatchObject({ files: dataFiles().length, total_rows: dataFiles().flatMap(linesOf).length });
    });
  }

  it('figures the roll-ups write while the copy runs are kept, and one dated in the future still goes', async () => {
    await configure('purge');
    await seedEverything();
    const row = (id: string, at: number) => sql.run(`INSERT INTO pulse_metrics (scope_type, scope_id, period_start, period_end, granularity, computed_at) VALUES ('user', ?, 1, 2, 'week', ?)`, [id, at]);
    const now = Math.floor(Date.now() / 1000);
    await run(async () => { await row('written-meanwhile', now + 60); await row('from-the-future', now + 86400); return true; });
    expect((await sql.all(`SELECT scope_id FROM pulse_metrics WHERE scope_id IN ('written-meanwhile', 'from-the-future')`))).toEqual([{ scope_id: 'written-meanwhile' }]);
  });

  it('when a record that went cannot be found to copy, or the late copy fails', async () => {
    await configure('purge');
    await seedEverything();
    const { client, schema } = await db();
    let before!: Awaited<ReturnType<typeof photograph>>;
    // Marked as stored long before the copy, so the late copy does not look for it.
    const hidden = await run(async () => { await client.insert(schema.coworkMessages).values(late('hidden', { ingested_at: daysAgo(50) })); before = await photograph(); return true; });
    expect(hidden.archive_error).toMatch(/^Records became due after the copy was taken \(cowork_messages: \d+ due, \d+ copied\)$/);
    expect(hidden.archived).toBeUndefined();
    await expectUntouched(before);

    vi.setSystemTime((NOW + 3600) * 1000);
    const failed = await run(async () => { await client.insert(schema.coworkMessages).values(late('late', { ingested_at: NOW + 3600 })); before = await photograph(); failOn = '/cowork_messages_chat/'; return true; });
    expect(failed.archive_error).toContain('bucket unreachable');
    await expectUntouched(before);
  });

  it('a failed query is reported with its cause and without its values', async () => {
    await configure('purge');
    const { client, schema } = await db();
    await client.insert(schema.chatAssistantMeta).values({ id: 'cm', conversation_id: 'c', user_id: 'u1', occurred_at: daysAgo(120) });
    failWith = new Error('Failed query: insert into x\nparams: somebody private', { cause: new Error('connection reset') });
    try {
      const result = await run();
      expect(result.archive_error).toContain('connection reset');
      expect(result.archive_error).not.toContain('somebody private');
      expect(JSON.stringify(await sql.all('SELECT * FROM error_events'))).not.toContain('somebody private');
    } finally { failWith = null; }
  });
});
