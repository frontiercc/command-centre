// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Each person's products, message counts, adoption health and alerts, one at a time or for everyone.
import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText } from '../json';
import { productExpr } from '@/lib/dashboard/product-sql';
import { PRODUCTS, zeroCounts, type ProductCounts, type ProductId } from '@/lib/dashboard/vendor';
import { OPENAI_SOURCES } from '@/lib/openai/sources';
import { rawAll } from '@/lib/db/raw';
import { getSnapshotsForUser } from './snapshots';
import { excludeClaudeChat } from './shared';
import type { Alert } from './alerts';

// ─── Per-person products (User Insights) ──────────────────────────────────

/** Tie-break order for a person's main product (Claude Code first, as before). */
const MAIN_PRODUCT_ORDER: ProductId[] = ['claude_code', 'claude_cowork', 'claude_chat', 'codex', 'chatgpt_work', 'chatgpt_chat'];
const OPENAI_PRODUCT_IDS = new Set<ProductId>(['chatgpt_chat', 'chatgpt_work', 'codex']);

/**
 * Per person, events per product over the last `days`: Claude's three from
 * the Analytics API snapshots where a person has them, otherwise from the
 * events; OpenAI's three always from the events (the Analytics API reports
 * Claude only).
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
      WHERE occurred_at >= ${cutoffTs} AND user_id IS NOT NULL ${userId ? sql`AND user_id = ${userId}` : sql``}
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
 * One person's events per product per UTC day over the last `days`, on the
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
  // getSnapshotsForUser falls back to the events; only real snapshot rows carry conversations or commits.
  const asnap = schema.analyticsSnapshots;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  const real = await db.select({ n: sql<number | string>`count(*)` }).from(asnap)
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
      WHERE user_id = ${userId} AND occurred_at >= ${cutoffTs}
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

export async function getUserAdoptionHealth(userId: string): Promise<'active' | 'shallow' | 'inactive'> {
  const snapshots = await getSnapshotsForUser(userId, 14);
  if (snapshots.length > 0) {
    const totalMessages = snapshots.reduce((sum, s) => sum + s.messages_sent, 0);
    const usesMultipleSurfaces = snapshots.some(s => s.surface_code > 0) || snapshots.some(s => s.surface_cowork > 0);
    if (totalMessages < 5) return 'inactive';
    if (!usesMultipleSurfaces) return 'shallow';
    return 'active';
  }

  // Fallback: check cowork_messages for agent-sourced data
  try {
    const db = await getTypedClient();
    const cm = schema.coworkMessages;
    const weekAgo = Math.floor(Date.now() / 1000) - 14 * 86400;
    const rows = await db
      .select({ count: sql<number | string>`count(*)` })
      .from(cm)
      .where(and(eq(cm.user_id, userId), gte(cm.occurred_at, weekAgo), excludeClaudeChat(cm)));
    const count = Number(rows[0]?.count ?? 0);
    if (count >= 5) return 'active';
    if (count > 0) return 'shallow';
  } catch { /* table might not exist */ }
  return 'inactive';
}

export async function getUserPrimarySurface(userId: string): Promise<string> {
  const counts = (await productCountsByUser(7, userId)).get(userId);
  return (counts && mainProductLabel(counts)) || 'None';
}

export async function getUserMessageCount7d(userId: string): Promise<number> {
  const db = await getTypedClient();
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  const asnap = schema.analyticsSnapshots;
  const rows = await db
    .select({ total: sql<number | string>`coalesce(sum(${asnap.messages_sent}), 0)` })
    .from(asnap)
    .where(and(eq(asnap.user_id, userId), gte(asnap.snapshot_date, cutoffStr)));
  const total = Number(rows[0]?.total ?? 0);

  // Fallback: count from cowork_messages. The snapshots report Claude only,
  // so a person who has them still gets their ChatGPT and Codex events.
  try {
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
    const cm = schema.coworkMessages;
    const coworkRows = await db
      .select({
        count: sql<number | string>`count(*)`,
        openai: sql<number | string>`count(*) FILTER (WHERE ${inArray(cm.source, [...OPENAI_SOURCES])})`,
      })
      .from(cm)
      .where(and(eq(cm.user_id, userId), gte(cm.occurred_at, weekAgo), excludeClaudeChat(cm)));
    return total > 0 ? total + Number(coworkRows[0]?.openai ?? 0) : Number(coworkRows[0]?.count ?? 0);
  } catch { return total; }
}

export async function getUserAlerts(userId: string): Promise<Alert[]> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select().from(a).where(eq(a.user_id, userId)).orderBy(desc(a.generated_at));
  return rows.map((r) => ({ ...r, raw_evidence: jsonToText(r.raw_evidence) })) as Alert[];
}

// ─── Batch user helpers (avoid N+1 on users list) ─────────────────────────

export async function getAllUserMessageCounts7d(): Promise<Map<string, number>> {
  const db = await getTypedClient();
  const result = new Map<string, number>();
  // App-clock cutoff string, 7 days back.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 7);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  // Enterprise path. GROUP BY user_id — the only non-aggregated SELECT
  // column IS the group key itself, so no strictness fix needed.
  const asnap = schema.analyticsSnapshots;
  const rows = await db
    .select({ user_id: asnap.user_id, total: sql<number | string>`coalesce(sum(${asnap.messages_sent}), 0)` })
    .from(asnap)
    .where(gte(asnap.snapshot_date, cutoffStr))
    .groupBy(asnap.user_id);
  for (const row of rows) {
    const total = Number(row.total);
    if (total > 0) result.set(row.user_id as string, total);
  }

  // Fallback: cowork_messages for users not in analytics. The snapshots
  // report Claude only, so a person who has them still gets their ChatGPT and
  // Codex events.
  try {
    const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
    const cm = schema.coworkMessages;
    const coworkRows = await db
      .select({
        user_id: cm.user_id,
        count: sql<number | string>`count(*)`,
        openai: sql<number | string>`count(*) FILTER (WHERE ${inArray(cm.source, [...OPENAI_SOURCES])})`,
      })
      .from(cm)
      .where(and(gte(cm.occurred_at, weekAgo), excludeClaudeChat(cm)))
      .groupBy(cm.user_id);
    for (const row of coworkRows) {
      const uid = row.user_id as string;
      const fromSnapshots = result.get(uid);
      if (fromSnapshots === undefined) result.set(uid, Number(row.count));
      else result.set(uid, fromSnapshots + Number(row.openai));
    }
  } catch { /* table might not exist */ }

  return result;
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

export async function getAllUserAdoptionHealth(): Promise<Map<string, 'active' | 'shallow' | 'inactive'>> {
  const db = await getTypedClient();
  const result = new Map<string, 'active' | 'shallow' | 'inactive'>();
  // App-clock cutoff string, 14 days back.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - 14);
  const cutoffStr = cutoff.toISOString().split('T')[0];

  // GROUP BY user_id — the only non-aggregated SELECT column IS the group key.
  const asnap = schema.analyticsSnapshots;
  const rows = await db
    .select({
      user_id: asnap.user_id,
      total_messages: sql<number | string>`sum(${asnap.messages_sent})`,
      uses_code: sql<number | string>`max(case when ${asnap.surface_code} > 0 then 1 else 0 end)`,
      uses_cowork: sql<number | string>`max(case when ${asnap.surface_cowork} > 0 then 1 else 0 end)`,
    })
    .from(asnap)
    .where(gte(asnap.snapshot_date, cutoffStr))
    .groupBy(asnap.user_id);

  for (const row of rows) {
    const totalMessages = Number(row.total_messages ?? 0);
    const usesCode = Number(row.uses_code ?? 0);
    const usesCowork = Number(row.uses_cowork ?? 0);
    const uid = row.user_id as string;
    if (totalMessages < 5) result.set(uid, 'inactive');
    else if (!usesCode && !usesCowork) result.set(uid, 'shallow');
    else result.set(uid, 'active');
  }

  // Fallback: cowork_messages for users not in analytics
  try {
    const twoWeeksAgo = Math.floor(Date.now() / 1000) - 14 * 86400;
    const cm = schema.coworkMessages;
    const coworkRows = await db
      .select({ user_id: cm.user_id, count: sql<number | string>`count(*)` })
      .from(cm)
      .where(and(gte(cm.occurred_at, twoWeeksAgo), excludeClaudeChat(cm)))
      .groupBy(cm.user_id);
    for (const row of coworkRows) {
      const uid = row.user_id as string;
      if (!result.has(uid)) {
        const count = Number(row.count);
        result.set(uid, count >= 5 ? 'active' : count > 0 ? 'shallow' : 'inactive');
      }
    }
  } catch { /* table might not exist */ }

  return result;
}
