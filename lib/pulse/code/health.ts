// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Developer Pulse — data health.
 *
 * A deterministic self-check over the last 30 days: which models can't be
 * priced, which are priced only via the Bedrock/Vertex normalisation
 * fallback (an estimate, not exact provider cost), how much OTel telemetry
 * arrived with no resolvable identity, and whether the ingestion/aggregation
 * pipeline is silently falling behind. No classifier involved — same
 * measured-not-judged stance as the rest of Developer Pulse.
 *
 * code_otel_metrics has no email column (see lib/otel/code-metrics-receiver.ts —
 * identity is resolved to a `users.id` or left null; the raw email is never
 * persisted on the row), so `unattributedOtel.distinctEmails` is always 0.
 *
 * Async Drizzle on Postgres, following the blessed query pattern — read-only,
 * no writes. COUNT()/MAX()
 * aggregates are STRINGS on Postgres (bigint) — Number()-coerced at every
 * read site (Policy B).
 */
import { and, isNotNull, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { getCodeModelRates, isEstimatedPricing } from '@/lib/pulse/code/rates';
import { isZeroRate } from '@/lib/pulse/code/rate-rows';
import { readSilenceSettings, readSilenceSurfaces } from '@/lib/alerts/system-health-alerts';
import type { SilenceSettings } from '@/lib/alerts/telemetry-silence';
import { readOpenAiLastArrivals } from '@/lib/health/openai-arrivals';
import { getConnectedProducts, openAiConnected } from '@/lib/sources/connected';

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

export interface CodeHealth {
  unpricedModels: Array<{ model: string; sessions: number; totalTokens: number; cachedTokens: number }>;
  /** Priced at $0 throughout by this hub's own rates, so their use counts as free. */
  zeroPricedModels: Array<{ model: string; sessions: number }>;
  estimatedModels: Array<{ model: string; sessions: number }>;
  unattributedOtel: { rows: number; distinctEmails: number };
  orphanSessions: number;
  malformedModelsJson: number;
  aggregatorLastRun: string | null;
  /** When telemetry counts as stopped: System health's own settings. */
  silence: SilenceSettings;
  lastCodeEvent: number | null;
  lastOtelIngest: number | null;
  lastMetaIngest: number | null;
  /**
   * Codex beside the Claude Code rows above, once OpenAI is connected (shown
   * or hidden: this is an admin check); null otherwise. Codex records always
   * carry a person (the OpenAI sync skips a record with no single plain email
   * and stores nothing for it), so there is no unmatched-person count.
   */
  codex: {
    /** Latest Codex record received: a prompt, a turn, a tool call or spend (by ingest time); null when none yet. */
    lastRecordAt: number | null;
    /** An admin has paused the OpenAI sync. */
    paused?: true;
  } | null;
}

interface ModelUsage {
  input: number;
  output: number;
  cache_creation: number;
  cache_read: number;
}

export async function getCodePulseHealth(): Promise<CodeHealth> {
  const client = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const since = now - THIRTY_DAYS_S;
  const rates = await getCodeModelRates();

  const css = schema.codeSessionStats;
  const cam = schema.codeAssistantMeta;
  const com = schema.codeOtelMetrics;

  // ─── Pricing coverage: walk 30d models_json, classify each distinct model ──
  const statsRows = await client
    .select({ session_id: css.session_id, models_json: css.models_json })
    .from(css)
    .where(gte(css.last_at, since));

  let malformedModelsJson = 0;
  const perModel = new Map<string, { sessions: Set<string>; totalTokens: number; cachedTokens: number }>();

  for (const row of statsRows) {
    if (!row.models_json) continue;
    let parsed: Record<string, ModelUsage>;
    try {
      parsed = JSON.parse(row.models_json);
    } catch {
      malformedModelsJson++;
      continue;
    }
    for (const [model, usage] of Object.entries(parsed)) {
      let entry = perModel.get(model);
      if (!entry) {
        entry = { sessions: new Set(), totalTokens: 0, cachedTokens: 0 };
        perModel.set(model, entry);
      }
      entry.sessions.add(row.session_id);
      entry.totalTokens += (usage.input ?? 0) + (usage.output ?? 0);
      entry.cachedTokens += (usage.cache_creation ?? 0) + (usage.cache_read ?? 0);
    }
  }

  // Codex turns (OpenAI Compliance API), priced from the same rate table.
  const ct = schema.codexTurns;
  const codexRows = await client
    .select({
      model: ct.model,
      session_id: ct.session_id,
      tokens: sql<number | string>`SUM(${ct.uncached_input_tokens} + ${ct.output_tokens})`,
      cached: sql<number | string>`SUM(${ct.cached_input_tokens})`,
    })
    .from(ct)
    .where(and(gte(ct.started_at, since), isNotNull(ct.model)))
    .groupBy(ct.model, ct.session_id);
  for (const r of codexRows) {
    const entry = perModel.get(r.model as string) ?? { sessions: new Set<string>(), totalTokens: 0, cachedTokens: 0 };
    entry.sessions.add(r.session_id);
    entry.totalTokens += Number(r.tokens ?? 0);
    entry.cachedTokens += Number(r.cached ?? 0);
    perModel.set(r.model as string, entry);
  }

  const unpricedModels: CodeHealth['unpricedModels'] = [];
  const zeroPricedModels: CodeHealth['zeroPricedModels'] = [];
  const estimatedModels: CodeHealth['estimatedModels'] = [];

  for (const [model, entry] of perModel.entries()) {
    if (rates[model] !== undefined) { // fully priced — not unpriced, not estimated
      if (isZeroRate(rates[model])) zeroPricedModels.push({ model, sessions: entry.sessions.size });
      continue;
    }

    if (isEstimatedPricing(model, rates)) {
      estimatedModels.push({ model, sessions: entry.sessions.size });
    } else {
      unpricedModels.push({ model, sessions: entry.sessions.size, totalTokens: entry.totalTokens, cachedTokens: entry.cachedTokens });
    }
  }

  // ─── Identity: unattributed OTel rows, last 30d ────────────────────────────
  const unattributedRows = await client
    .select({ c: sql<number | string>`COUNT(*)` })
    .from(com)
    .where(and(isNull(com.user_id), gte(com.occurred_at, since)));

  // code_otel_metrics has no email column — the receiver resolves identity to
  // users.id or drops it; the raw email attribute is never persisted. Always 0.
  const unattributedOtel = { rows: Number(unattributedRows[0]?.c ?? 0), distinctEmails: 0 };

  // ─── Timestamps ─────────────────────────────────────────────────────────────
  const aggregatorLastRunRaw = await getConfigValue('codeAggregatorLastRun');
  const aggregatorLastRun = aggregatorLastRunRaw ? aggregatorLastRunRaw : null;

  // ─── Pipeline: orphan sessions — meta exists, no rollup ever ran ───────────
  // Exclude rows ingested strictly after the aggregator's last run — those
  // simply haven't had a chance to roll up yet (arrived mid-cycle or since),
  // which is normal pipeline lag, not an orphan. When the aggregator has
  // never run, there's no cutoff to apply and all matching rows count, same
  // as before this fix.
  const aggregatorLastRunTs = aggregatorLastRun
    ? Math.floor(new Date(aggregatorLastRun).getTime() / 1000)
    : null;
  const orphanConditions = [gte(cam.ingested_at, since), isNull(css.session_id)];
  if (aggregatorLastRunTs !== null) {
    orphanConditions.push(lte(cam.ingested_at, aggregatorLastRunTs));
  }
  const orphanRows = await client
    .select({ c: sql<number | string>`COUNT(DISTINCT ${cam.session_id})` })
    .from(cam)
    .leftJoin(css, eq(css.session_id, cam.session_id))
    .where(and(...orphanConditions));
  const orphanSessions = Number(orphanRows[0]?.c ?? 0);

  // By when each arrived, from the telemetry-silence alert's own reading, so the two agree.
  const arrivals = new Map((await readSilenceSurfaces()).map(x => [x.key, x.lastReceivedAt]));
  const lastCodeEvent = arrivals.get('code') ?? null;
  const lastOtelIngest = arrivals.get('code_metrics') ?? null;

  const lastMetaRows = await client
    .select({ m: sql<number | string | null>`MAX(${cam.ingested_at})` })
    .from(cam);
  const lastMetaIngest = lastMetaRows[0]?.m != null ? Number(lastMetaRows[0].m) : null;

  // ─── Codex: latest record received, once OpenAI is connected ───────────────
  let codex: CodeHealth['codex'] = null;
  if (openAiConnected(await getConnectedProducts())) {
    // The alert leaves OpenAI's sources out while an admin has paused the sync.
    codex = { lastRecordAt: (await readOpenAiLastArrivals()).codex, ...(arrivals.has('codex') ? {} : { paused: true as const }) };
  }

  return {
    unpricedModels,
    zeroPricedModels,
    estimatedModels,
    unattributedOtel,
    orphanSessions,
    malformedModelsJson,
    aggregatorLastRun,
    silence: await readSilenceSettings(),
    lastCodeEvent,
    lastOtelIngest,
    lastMetaIngest,
    codex,
  };
}
