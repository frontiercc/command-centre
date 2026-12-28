// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Classifier-health data layer — read-only aggregates over
 * code_session_classifications (+ queue depth from
 * getClassifierQueueDepth). No new tables, no writes.
 *
 * Consumed by the Classifier Health admin tab + the classifier
 * API route.
 */
import { desc, eq, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';
import { getClassifierQueueDepth } from '@/lib/pulse/code/classifier';

export async function getClassifierHealth(nowS?: number) {
  const client = await getTypedClient();
  const csc = schema.codeSessionClassifications;
  const rows = await client.select({
    classified: sql<number | string | null>`SUM(CASE WHEN ${csc.status} = 'classified' THEN 1 ELSE 0 END)`,
    failed:     sql<number | string | null>`SUM(CASE WHEN ${csc.status} = 'failed' THEN 1 ELSE 0 END)`,
  }).from(csc);
  const c = rows[0];
  return {
    enabled: (await getConfigValue('codeClassifierEnabled')) !== 'false',
    model: (await getConfigValue('codeClassifierModel')) || 'claude-haiku-5-5',
    queue: await getClassifierQueueDepth(nowS),
    classified: Number(c?.classified ?? 0),
    failed: Number(c?.failed ?? 0),
    lastRunAt: (await getConfigValue('codeClassifierLastRun')) || null,
  };
}

/**
 * Classified (30 days) and failed sessions for Claude Code and for Codex
 * ('codex:' sessions). Empty until a Codex session exists, so the tab shows
 * the table only once there are two products to compare.
 */
export async function getClassifierByProduct(nowS?: number): Promise<Array<{ product: 'claude_code' | 'codex'; classified: number; failed: number }>> {
  const now = nowS ?? Math.floor(Date.now() / 1000);
  const client = await getTypedClient();
  const csc = schema.codeSessionClassifications;
  const product = sql<string>`CASE WHEN ${csc.session_id} LIKE 'codex:%' THEN 'codex' ELSE 'claude_code' END`;
  const rows = await client.select({
    product,
    classified: sql<number | string>`SUM(CASE WHEN ${csc.status} = 'classified' AND ${csc.classified_at} >= ${now - 30 * 86400} THEN 1 ELSE 0 END)`,
    failed: sql<number | string>`SUM(CASE WHEN ${csc.status} = 'failed' THEN 1 ELSE 0 END)`,
  }).from(csc).groupBy(product);
  const codexSessions = await client.select({ x: sql<number>`1` }).from(schema.codeSessionStats)
    .where(sql`${schema.codeSessionStats.session_id} LIKE 'codex:%'`).limit(1);
  if (codexSessions.length === 0) return [];
  return (['claude_code', 'codex'] as const).map(p => {
    const r = rows.find(x => x.product === p);
    return { product: p, classified: Number(r?.classified ?? 0), failed: Number(r?.failed ?? 0) };
  });
}

/** Judged by the classifier: runs of a script are stamped by a rule at full confidence, so they say nothing about it. */
const JUDGED = sql`${schema.codeSessionClassifications.status} = 'classified' AND ${schema.codeSessionClassifications.work_type} <> ${AUTOMATED_WORK_TYPE}`;

export async function getTierDistribution() {
  const client = await getTypedClient();
  const csc = schema.codeSessionClassifications;
  const countTier = async (t: number) => {
    const r = await client.select({ c: sql<number | string>`COUNT(*)` }).from(csc)
      .where(sql`${JUDGED} AND ${csc.tier} = ${t}`);
    return Number(r[0]?.c ?? 0);
  };
  return { tier1: await countTier(1), tier2: await countTier(2), tier3: await countTier(3) };
}

export async function getConfidenceHistogram(): Promise<number[]> {
  const client = await getTypedClient();
  const csc = schema.codeSessionClassifications;
  const rows = await client.select({ confidence: csc.confidence }).from(csc).where(JUDGED);
  const buckets = new Array(11).fill(0);
  for (const r of rows) {
    const v = Number(r.confidence);
    const idx = v >= 1 ? 10 : Math.max(0, Math.min(9, Math.floor(v * 10)));
    buckets[idx]++;
  }
  return buckets;
}

export async function getCurrentFailures(limit = 50) {
  const client = await getTypedClient();
  const csc = schema.codeSessionClassifications;
  return client.select({
    session_id: csc.session_id, user_id: csc.user_id,
    user: sql<string | null>`(SELECT COALESCE(NULLIF(au.display_name, ''), NULLIF(u.display_name, ''), u.email) FROM users u
      LEFT JOIN admin_users au ON au.linked_cowork_user_id = u.id WHERE u.id = code_session_classifications.user_id LIMIT 1)`,
    classifier_model: csc.classifier_model, error: csc.error, classified_at: csc.classified_at,
  }).from(csc).where(eq(csc.status, 'failed')).orderBy(desc(csc.classified_at)).limit(limit);
}
