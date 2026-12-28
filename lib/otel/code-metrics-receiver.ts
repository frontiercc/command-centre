// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Developer Pulse OTel pivot, Phase 1 — OpenTelemetry METRICS receiver.
 *
 * Claude Code exports productivity metrics (engaged time, lines of code, commits,
 * PRs, edit accept/reject) that CCC never ingested while it consumed only the
 * logs/events stream. This receiver parses OTLP `resourceMetrics` for the
 * `claude-code*` service family and writes one row per data point into
 * `code_otel_metrics`. The hourly aggregator rolls them up per scope.
 *
 * Standing decision: NO repo attribution (cwd is not in Claude Code OTel). These
 * metrics are keyed to the developer (user.email) — already in Developer Pulse scope.
 *
 * Temporality: a client set to delta sends each data point as an increment, stored as it is. A
 * client set to cumulative (the OTLP default, and what Prometheus and Grafana backends want) sends
 * a running total since its start time. For those, the receiver keeps the last total per series in
 * otel_cumulative_series and stores only the increase since the previous report, so every row is an
 * increment and the aggregator can SUM them whatever the client was set to. A total lower than the
 * last one, or a new start time, is a restarted counter, and its value is the increase.
 *
 * Async Drizzle on Postgres. Each data point is one statement, so it is saved
 * whole or not at all and a resent batch is safe: an increment is an
 * insert-or-ignore, and a running total is saved in the same statement as the
 * increase it gives. The receiver acquires its own client via getTypedClient().
 */
import { and, eq, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawGet } from '@/lib/db/raw';
import { schema } from '@/lib/db/schema';
import { lookupOtelUserId } from '@/lib/otel/resolve-user';

/** OTLP key-value attribute as it arrives in JSON payloads. */
interface OtlpAttr {
  key: string;
  value: {
    stringValue?: string;
    intValue?: string | number;
    doubleValue?: number;
    boolValue?: boolean;
  };
}

interface OtlpDataPoint {
  attributes?: OtlpAttr[];
  asInt?: string | number;
  asDouble?: number;
  timeUnixNano?: string;
  startTimeUnixNano?: string;
}

interface OtlpMetric {
  name?: string;
  sum?: { dataPoints?: OtlpDataPoint[]; aggregationTemporality?: number | string };
  gauge?: { dataPoints?: OtlpDataPoint[] };
}

interface OtlpMetricsPayload {
  resourceMetrics?: Array<{
    resource?: { attributes?: OtlpAttr[] };
    scopeMetrics?: Array<{ metrics?: OtlpMetric[] }>;
  }>;
}

export interface ProcessResult {
  processed: number;
  skipped: number;
  errors: string[];
}

/**
 * Phase 1 metric whitelist. `typeAttr` is the data-point attribute whose value
 * we persist into `code_otel_metrics.type` (null when the metric has no sub-type).
 */
const CAPTURED_METRICS: Record<string, { typeAttr: string | null }> = {
  'claude_code.active_time.total': { typeAttr: 'type' },      // user | cli
  'claude_code.lines_of_code.count': { typeAttr: 'type' },    // added | removed
  'claude_code.commit.count': { typeAttr: null },
  'claude_code.pull_request.count': { typeAttr: null },
  'claude_code.code_edit_tool.decision': { typeAttr: 'decision' }, // accept | reject
};

function getAttr(attributes: OtlpAttr[], key: string): string | undefined {
  const attr = attributes.find(a => a.key === key);
  if (!attr) return undefined;
  const v = attr.value;
  return v.stringValue ?? v.intValue?.toString() ?? undefined;
}

function dataPointValue(dp: OtlpDataPoint): number {
  if (dp.asDouble != null) return dp.asDouble;
  if (dp.asInt != null) return Number(dp.asInt);
  return 0;
}

function dataPointSeconds(dp: OtlpDataPoint): number {
  if (dp.timeUnixNano) {
    const n = Number(dp.timeUnixNano);
    if (!isNaN(n) && n > 0) return Math.floor(n / 1e9);
  }
  return Math.floor(Date.now() / 1000);
}

/** Each failed attempt means another report of the series was saved, so this many is never reached in practice. */
const SERIES_ATTEMPTS = 20;

/** OTLP's cumulative temporality, as a number (2) or as the enum's name in JSON. */
export function isCumulative(metric: OtlpMetric): boolean {
  const t = metric.sum?.aggregationTemporality;
  return t === 2 || t === '2' || t === 'AGGREGATION_TEMPORALITY_CUMULATIVE';
}

/** The increase a running total reports since the last one seen for its series. */
export function increaseSince(
  last: { value: number; startTime: number | null; lastTime: number } | undefined,
  point: { value: number; startTime: number | null; time: number },
): number | null {
  if (!last) return point.value;
  if (point.time <= last.lastTime) return null; // already counted, or arrived late
  const restarted = point.value < last.value
    || (point.startTime !== null && last.startTime !== null && point.startTime !== last.startTime);
  return restarted ? point.value : point.value - last.value;
}

function nanosToSeconds(v: string | undefined): number | null {
  if (!v) return null;
  const n = Number(v);
  return !isNaN(n) && n > 0 ? Math.floor(n / 1e9) : null;
}

/**
 * Process an OTLP Metrics payload (resourceMetrics) for the claude-code* family.
 * Writes captured data points into code_otel_metrics (INSERT OR IGNORE, idempotent).
 */
export async function processCodeOtlpMetrics(payload: unknown): Promise<ProcessResult> {
  const result: ProcessResult = { processed: 0, skipped: 0, errors: [] };

  const p = payload as OtlpMetricsPayload;
  if (!p?.resourceMetrics?.length) {
    result.errors.push('No resourceMetrics in payload');
    return result;
  }

  const client = await getTypedClient();
  const com = schema.codeOtelMetrics;
  const ocs = schema.otelCumulativeSeries;

  // Excluded emails — same config key as the logs receiver.
  const excludedRows = await client
    .select({ value: schema.config.value })
    .from(schema.config)
    .where(eq(schema.config.key, 'otel_excluded_emails'))
    .limit(1);
  let excludedEmails: string[] = [];
  if (excludedRows[0]?.value) {
    try { excludedEmails = JSON.parse(excludedRows[0].value); } catch { /* malformed — ignore */ }
  }

  const userIdCache = new Map<string, string>();
  for (const rm of p.resourceMetrics) {
    const resAttrs = rm.resource?.attributes ?? [];

    // Only the claude-code* family (CLI + Desktop + future entrypoints). Cowork is 'cowork'.
    const serviceName = getAttr(resAttrs, 'service.name') ?? '';
    if (serviceName !== 'claude-code' && !serviceName.startsWith('claude-code-')) {
      result.skipped++;
      continue;
    }

    for (const sm of rm.scopeMetrics ?? []) {
      for (const metric of sm.metrics ?? []) {
        const name = metric.name ?? '';
        const spec = CAPTURED_METRICS[name];
        if (!spec) { result.skipped++; continue; }

        const cumulative = isCumulative(metric);
        // Running totals are read oldest first, so each one is compared with the one before it.
        const dataPoints = [...(metric.sum?.dataPoints ?? metric.gauge?.dataPoints ?? [])];
        if (cumulative) dataPoints.sort((a, b) => dataPointSeconds(a) - dataPointSeconds(b));
        for (const dp of dataPoints) {
          const dpAttrs = dp.attributes ?? [];

          // Identity lives on the data-point attributes (resource carries only
          // service/os/host), mirroring the logs receiver. Resource is a fallback.
          const email = getAttr(dpAttrs, 'user.email') ?? getAttr(resAttrs, 'user.email');
          if (!email) { result.skipped++; continue; }
          if (excludedEmails.some(e => e.trim().toLowerCase() === email.toLowerCase())) {
            result.skipped++;
            continue;
          }

          // Same person the log receivers resolve to (lib/otel/resolve-user.ts).
          // The OTel user.id is an installation id, so it is used only when no
          // other person holds it — otherwise a second Claude account's metrics
          // were credited to whoever first sent from that machine. Memoised per
          // request: one lookup per person, not per data point.
          const installationId = getAttr(dpAttrs, 'user.id') ?? getAttr(resAttrs, 'user.id') ?? null;
          const cacheKey = `${email.toLowerCase()}|${installationId ?? ''}`;
          let userId = userIdCache.get(cacheKey);
          if (userId === undefined) {
            userId = await lookupOtelUserId(client, email, installationId);
            userIdCache.set(cacheKey, userId);
          }

          const sessionId = getAttr(dpAttrs, 'session.id') ?? getAttr(resAttrs, 'session.id') ?? null;
          const type = spec.typeAttr ? (getAttr(dpAttrs, spec.typeAttr) ?? null) : null;
          const model = getAttr(dpAttrs, 'model') ?? null;
          const language = getAttr(dpAttrs, 'language') ?? null;
          const value = dataPointValue(dp);
          const occurredAt = dataPointSeconds(dp);

          // Deterministic dedup id: a re-POSTed batch maps to the same key. A
          // session names one person; without one the id must, or two people
          // reporting in the same second would be taken for one.
          const sharedId = [name, sessionId ?? '', type ?? '', model ?? '', language ?? '', occurredAt].join('|');
          const id = sessionId ? sharedId : `${sharedId}|${userId}`;
          if (!sessionId) {
            // Saved before 1.10.3 under the id without the person: already counted.
            const [counted] = await client.select({ id: com.id }).from(com).where(and(eq(com.id, sharedId), eq(com.user_id, userId))).limit(1);
            if (counted) { result.processed++; continue; }
          }

          if (cumulative) {
            const seriesKey = [name, userId, sessionId ?? '', type ?? '', model ?? '', language ?? ''].join('|');
            const startTime = nanosToSeconds(dp.startTimeUnixNano);
            // Two reports of one series can arrive together, so each is worked
            // out against the last total and saved only while that is still the
            // last; otherwise it is worked out again.
            let done: 'saved' | 'counted' | null = null;
            for (let attempt = 0; done === null; attempt++) {
              if (attempt === SERIES_ATTEMPTS) throw new Error('a metric series kept changing while a report of it was saved');
              const [prev] = await client.select().from(ocs).where(eq(ocs.series_key, seriesKey)).limit(1);
              const increase = increaseSince(
                prev ? { value: prev.value, startTime: prev.start_time, lastTime: prev.last_time } : undefined,
                { value, startTime, time: occurredAt },
              );
              if (increase === null) { done = 'counted'; break; }
              const now = Math.floor(Date.now() / 1000);
              // One statement: with only the total saved, a resend would read
              // "already counted" and the increase would be lost.
              const saved = await rawGet<{ n: number | string }>(client, sql`
                WITH total AS (
                  INSERT INTO otel_cumulative_series AS s (series_key, user_id, start_time, last_time, value, updated_at)
                  VALUES (${seriesKey}, ${userId}, ${startTime}, ${occurredAt}, ${value}, ${now})
                  ON CONFLICT (series_key) DO UPDATE SET user_id = excluded.user_id, start_time = excluded.start_time,
                    last_time = excluded.last_time, value = excluded.value, updated_at = excluded.updated_at
                  WHERE s.last_time = ${prev?.last_time ?? null}::bigint AND s.value = ${prev?.value ?? null}::double precision
                  RETURNING 1
                ), added AS (
                  INSERT INTO code_otel_metrics (id, user_id, session_id, metric_name, value, type, model, language, occurred_at)
                  SELECT ${id}::text, ${userId}::text, ${sessionId}::text, ${name}::text, ${increase}::double precision,
                         ${type}::text, ${model}::text, ${language}::text, ${occurredAt}::bigint
                  FROM total
                  ON CONFLICT (id) DO NOTHING
                )
                SELECT COUNT(*) AS n FROM total`);
              if (Number(saved?.n) > 0) done = 'saved';
            }
            if (done === 'counted') { result.skipped++; continue; }
            result.processed++;
            continue;
          }

          await client
            .insert(com)
            .values({
              id,
              user_id: userId,
              session_id: sessionId,
              metric_name: name,
              value,
              type,
              model,
              language,
              occurred_at: occurredAt,
            })
            .onConflictDoNothing();
          result.processed++;
        }
      }
    }
  }

  return result;
}
