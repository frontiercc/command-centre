// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Each person's products, message counts, adoption health and alerts, one at a time or for everyone.
import { and, desc, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText } from '../json';
import { productExpr, promptClause } from '@/lib/dashboard/product-sql';
import { PRODUCTS, zeroCounts, type ProductCounts, type ProductId } from '@/lib/dashboard/vendor';
import { rawAll } from '@/lib/db/raw';
import { getSnapshotsForUser } from './snapshots';
import type { Alert } from './alerts';

// ─── Per-person products (User Insights) ──────────────────────────────────

/** Tie-break order for a person's main product (Claude Code first, as before). */
const MAIN_PRODUCT_ORDER: ProductId[] = ['claude_code', 'claude_cowork', 'claude_chat', 'codex', 'chatgpt_work', 'chatgpt_chat'];
const OPENAI_PRODUCT_IDS = new Set<ProductId>(['chatgpt_chat', 'chatgpt_work', 'codex']);

/**
 * Per person, prompts per product over the last `days`: Claude's three from
 * the Analytics API snapshots where a person has them (Chat and Cowork
 * messages, Claude Code sessions), otherwise from the stored prompts; OpenAI's
 * three always from the stored prompts (the Analytics API reports Claude only).
 * Messages (7d), the main product and adoption health all read this one count,
 * Claude Chat included, so a person reads the same whichever way Claude Chat
 * reaches the Hub.
 */
async function productCountsByUser(days: number, userId?: string): Promise<Map<string, ProductCounts>> {
  const db = await getTypedClient();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const cutoffStr = cutoff.toISOString().split('T')[0];
  const cutoffTs = Math.floor(Date.now() / 1000) - days * 86400;
  const result = new Map<string, ProductCounts>();
  const countsFor = (uid: string) => {
    let c = result.get(uid);
    if (!c) { c = zeroCounts(); result.set(uid, c); }
    return c;
  };

  const asnap = schema.analyticsSnapshots;
  const snapConds = [gte(asnap.snapshot_date, cutoffStr)];
  if (userId) snapConds.push(eq(asnap.user_id, userId));
  const snaps = await db
    .select({
      user_id: asnap.user_id,
      chat: sql<number | string>`sum(${asnap.surface_chat})`,
      code: sql<number | string>`sum(${asnap.surface_code})`,
      cowork: sql<number | string>`sum(${asnap.surface_cowork})`,
    })
    .from(asnap)
    .where(and(...snapConds))
    .groupBy(asnap.user_id);
  const fromSnapshots = new Set<string>();
  for (const r of snaps) {
    const chat = Number(r.chat ?? 0);
    const code = Number(r.code ?? 0);
    const cowork = Number(r.cowork ?? 0);
    if (chat + code + cowork <= 0) continue;
    const c = countsFor(r.user_id as string);
    c.claude_chat += chat;
    c.claude_code += code;
    c.claude_cowork += cowork;
    fromSnapshots.add(r.user_id as string);
  }

  try {
    const rows = await rawAll<{ user_id: string; product: ProductId; n: number | string }>(db, sql`
      SELECT user_id, ${sql.raw(productExpr())} AS product, COUNT(*) AS n
      FROM cowork_messages
      WHERE occurred_at >= ${cutoffTs} AND ${sql.raw(promptClause())} AND user_id IS NOT NULL ${userId ? sql`AND user_id = ${userId}` : sql``}
      GROUP BY 1, 2`);
    for (const r of rows) {
      if (fromSnapshots.has(r.user_id) && !OPENAI_PRODUCT_IDS.has(r.product)) continue;
      countsFor(r.user_id)[r.product] += Number(r.n);
    }
  } catch { /* table might not exist */ }
  return result;
}

/** The product a person used most: its label (Claude Cowork, ChatGPT Chat, Codex...), or null. */
function mainProductLabel(c: ProductCounts): string | null {
  let best: ProductId | null = null;
  for (const id of MAIN_PRODUCT_ORDER) if (c[id] > 0 && (best === null || c[id] > c[best])) best = id;
  return best ? PRODUCTS.find((p) => p.id === best)!.label : null;
}

/**
 * One person's prompts per product per UTC day over the last `days`, on the
 * same rule as productCountsByUser.
 */
export async function getUserProductDays(userId: string, days: number = 30): Promise<Array<{ date: string; total: number; counts: ProductCounts }>> {
  const db = await getTypedClient();
  const byDay = new Map<string, ProductCounts>();
  const countsFor = (d: string) => {
    let c = byDay.get(d);
    if (!c) { c = zeroCounts(); byDay.set(d, c); }
    return c;
  };
  const snaps = await getSnapshotsForUser(userId, days);
  // getSnapshotsForUser falls back to the stored prompts, so whether there are real rows is asked here.
  // As in productCountsByUser, rows with nothing in them leave the stored prompts to stand.
  const asnap = schema.analyticsSnapshots;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const real = await db.select({ n: sql<number | string>`coalesce(sum(${asnap.surface_chat} + ${asnap.surface_code} + ${asnap.surface_cowork}), 0)` }).from(asnap)
    .where(and(eq(asnap.user_id, userId), gte(asnap.snapshot_date, cutoff.toISOString().split('T')[0])));
  const hasSnapshots = Number(real[0]?.n ?? 0) > 0;
  if (hasSnapshots) {
    for (const r of snaps) {
      const c = countsFor(r.snapshot_date);
      c.claude_chat += r.surface_chat;
      c.claude_code += r.surface_code;
      c.claude_cowork += r.surface_cowork;
    }
  }
  try {
    const cutoffTs = Math.floor(Date.now() / 1000) - days * 86400;
    const rows = await rawAll<{ day: string; product: ProductId; n: number | string }>(db, sql`
      SELECT to_char(to_timestamp(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
             ${sql.raw(productExpr())} AS product, COUNT(*) AS n
      FROM cowork_messages
      WHERE user_id = ${userId} AND occurred_at >= ${cutoffTs} AND ${sql.raw(promptClause())}
      GROUP BY 1, 2`);
    for (const r of rows) {
      if (hasSnapshots && !OPENAI_PRODUCT_IDS.has(r.product)) continue;
      countsFor(r.day)[r.product] += Number(r.n);
    }
  } catch { /* table might not exist */ }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, counts, total: Object.values(counts).reduce((t, n) => t + n, 0) }));
}

// ─── User detail enrichment ───────────────────────────────────────────────

export type AdoptionHealth = 'active' | 'shallow' | 'inactive';

/** How active somebody is, from their prompts in the last 14 days in any product: active from 5, 1 to 4 shallow, none inactive. */
function adoptionHealth(prompts: number): AdoptionHealth {
  if (prompts >= 5) return 'active';
  return prompts > 0 ? 'shallow' : 'inactive';
}

const totalOf = (c: ProductCounts | undefined): number => (c ? Object.values(c).reduce((t, n) => t + n, 0) : 0);

export async function getUserAdoptionHealth(userId: string): Promise<AdoptionHealth> {
  return adoptionHealth(totalOf((await productCountsByUser(14, userId)).get(userId)));
}

export async function getUserPrimarySurface(userId: string): Promise<string> {
  const counts = (await productCountsByUser(7, userId)).get(userId);
  return (counts && mainProductLabel(counts)) || 'None';
}

export async function getUserMessageCount7d(userId: string): Promise<number> {
  return totalOf((await productCountsByUser(7, userId)).get(userId));
}

export async function getUserAlerts(userId: string): Promise<Alert[]> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select().from(a).where(eq(a.user_id, userId)).orderBy(desc(a.generated_at));
  return rows.map((r) => ({ ...r, raw_evidence: jsonToText(r.raw_evidence) })) as Alert[];
}

// ─── Batch user helpers (avoid N+1 on users list) ─────────────────────────

export async function getAllUserMessageCounts7d(): Promise<Map<string, number>> {
  return new Map([...await productCountsByUser(7)].map(([uid, c]) => [uid, totalOf(c)]));
}

export async function getAllUserOpenAlertCounts(): Promise<Map<string, number>> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db
    .select({ user_id: a.user_id, count: sql<number | string>`count(*)` })
    .from(a)
    .where(and(eq(a.status, 'open'), isNotNull(a.user_id)))
    .groupBy(a.user_id);
  const result = new Map<string, number>();
  for (const row of rows) {
    if (row.user_id) result.set(row.user_id, Number(row.count));
  }
  return result;
}

export async function getAllUserPrimarySurfaces(): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  for (const [uid, counts] of await productCountsByUser(7)) {
    const label = mainProductLabel(counts);
    if (label) result.set(uid, label);
  }
  return result;
}

export async function getAllUserAdoptionHealth(): Promise<Map<string, AdoptionHealth>> {
  return new Map([...await productCountsByUser(14)].map(([uid, c]) => [uid, adoptionHealth(totalOf(c))]));
}
