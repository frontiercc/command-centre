// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Alerts: list, count, change status, insert and delete.
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText, textToJsonValue } from '../json';
import { rowsAffected } from './shared';
import { departmentMembersSql } from '@/lib/pulse/department-members';

export interface Alert {
  id: string;
  user_id: string | null;
  alert_type: string;
  severity: string;
  title: string;
  explanation: string;
  raw_evidence: string | null; // JSON string
  status: string;
  generated_at: number;
  resolved_at: number | null;
  resolved_by: string | null;
  /** Resolved display name for user_id (admin_users linked wins over users), or null if unresolved. Additive — never overwrites user_id. */
  user_display_name?: string | null;
}

// ─── Alerts ───────────────────────────────────────────────────────────────

export interface AlertFilters {
  status?: string;
  department?: string;
  /** Restrict to these alert_type values (e.g. from typesForCategory()); empty/undefined = no filter. */
  types?: string[];
  /** Raised at or after `from` and before `until` (epoch seconds). */
  from?: number;
  until?: number;
}

export async function getAlerts(statusOrFilters?: string | AlertFilters): Promise<Alert[]> {
  const filters: AlertFilters = typeof statusOrFilters === 'string'
    ? { status: statusOrFilters }
    : (statusOrFilters || {});

  const db = await getTypedClient();
  const a = schema.alerts;
  const u = schema.users;
  const au = schema.adminUsers;

  const conditions = [];
  if (filters.status) conditions.push(eq(a.status, filters.status));
  if (filters.department) conditions.push(sql`${a.user_id} IN (${departmentMembersSql(filters.department)})`);
  if (filters.types && filters.types.length > 0) conditions.push(inArray(a.alert_type, filters.types));
  if (filters.from !== undefined) conditions.push(gte(a.generated_at, filters.from));
  if (filters.until !== undefined) conditions.push(lt(a.generated_at, filters.until));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  // Resolve alerts.user_id (a UUID) to a display name the same way the audit
  // builders do (getComplianceEvents / getCoworkEventsForAudit): admin_users
  // (linked_cowork_user_id) wins over the plain users row. Returned as an
  // ADDITIVE field — user_id itself is never overwritten, other consumers
  // still need the real id.
  const rows = await db
    .select({
      alert: a,
      // The email is the last resort so the page never has to show the raw id.
      userDisplayName: sql<string | null>`COALESCE(${au.display_name}, ${u.display_name}, ${u.email})`,
    })
    .from(a)
    .leftJoin(u, eq(a.user_id, u.id))
    .leftJoin(au, eq(au.linked_cowork_user_id, a.user_id))
    .where(where)
    .orderBy(desc(a.generated_at))
    .limit(500);

  // Some generators (code_cost_spike, code_model_policy) interpolate the raw
  // user_id directly into title/explanation at creation time. When a display
  // name resolves, substitute it in-place so text stays readable even for
  // OTel-derived ids that aren't human-readable (e.g. an internal hash) —
  // the stored row itself is untouched, this is presentation-only.
  const substituteName = (text: string, userId: string | null, displayName: string | null): string =>
    displayName && userId ? text.split(userId).join(displayName) : text;

  // The evidence carries the raw id too (code_cost_spike stores user_id, and
  // code_model_policy a "<id>:<model>" subject); the Alerts page prints it as
  // it is. Show the person's name there instead: "user_id": "<id>" becomes
  // "user": "<name>". Presentation-only, like the swap above; the stored
  // evidence keeps the id, which the generators' dedup reads.
  const nameEvidence = (evidence: string | null, userId: string | null, displayName: string | null): string | null => {
    if (!evidence || !userId || !displayName) return evidence;
    try {
      const parsed: unknown = JSON.parse(evidence);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return substituteName(evidence, userId, displayName);
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (k === 'user_id' && v === userId) out.user = displayName;
        else out[k] = typeof v === 'string' ? substituteName(v, userId, displayName) : v;
      }
      return JSON.stringify(out);
    } catch {
      return substituteName(evidence, userId, displayName);
    }
  };

  // Policy A: raw_evidence normalised to a JSON string.
  return rows.map((r) => ({
    ...r.alert,
    raw_evidence: nameEvidence(jsonToText(r.alert.raw_evidence), r.alert.user_id, r.userDisplayName),
    user_display_name: r.userDisplayName,
    title: substituteName(r.alert.title, r.alert.user_id, r.userDisplayName),
    explanation: substituteName(r.alert.explanation, r.alert.user_id, r.userDisplayName),
  })) as Alert[];
}

export async function getAlertById(id: string): Promise<Alert | undefined> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select().from(a).where(eq(a.id, id)).limit(1);
  const row = rows[0];
  if (!row) return undefined;
  return { ...row, raw_evidence: jsonToText(row.raw_evidence) } as Alert;
}

export async function getOpenAlertCount(): Promise<number> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select({ count: sql<number | string>`count(*)` }).from(a).where(eq(a.status, 'open'));
  return Number(rows[0]?.count ?? 0);
}

export async function getOpenAlertsBySeverity(): Promise<Record<string, number>> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db
    .select({ severity: a.severity, count: sql<number | string>`count(*)` })
    .from(a)
    .where(eq(a.status, 'open'))
    .groupBy(a.severity);

  const result: Record<string, number> = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const row of rows) {
    result[row.severity] = Number(row.count);
  }
  return result;
}

export async function getRecentAlerts(limit: number = 5): Promise<Alert[]> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select().from(a).orderBy(desc(a.generated_at)).limit(limit);
  return rows.map((r) => ({ ...r, raw_evidence: jsonToText(r.raw_evidence) })) as Alert[];
}

/** Returns the epoch-seconds timestamp of the most recent alert, or 0 if none exist. */
export async function getLatestAlertTimestamp(): Promise<number> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db.select({ ts: sql<number | string | null>`max(${a.generated_at})` }).from(a);
  const ts = rows[0]?.ts;
  return ts == null ? 0 : Number(ts);
}

/** Returns true if a recent alert already exists for this user + alert_type (any status within 7 days). */
export async function hasRecentAlertForUserAndType(userId: string | null, alertType: string): Promise<boolean> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const sevenDaysAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
  // Postgres's `IS` operator only accepts NULL/TRUE/FALSE/DISTINCT FROM, not
  // an arbitrary bound text value, so NULL vs non-NULL branches on
  // isNull()/eq().
  const userCond = userId === null ? isNull(a.user_id) : eq(a.user_id, userId);
  const rows = await db
    .select({ count: sql<number | string>`count(*)` })
    .from(a)
    .where(and(eq(a.alert_type, alertType), userCond, gte(a.generated_at, sevenDaysAgo)));
  return Number(rows[0]?.count ?? 0) > 0;
}

export async function updateAlertStatus(
  id: string,
  status: string,
  resolvedBy?: string
): Promise<void> {
  const db = await getTypedClient();
  const a = schema.alerts;
  if (status === 'resolved' || status === 'dismissed') {
    // App-clock timestamp.
    const nowS = Math.floor(Date.now() / 1000);
    await db.update(a).set({ status, resolved_at: nowS, resolved_by: resolvedBy || null }).where(eq(a.id, id));
  } else {
    await db.update(a).set({ status }).where(eq(a.id, id));
  }
}

export async function bulkUpdateAlertStatus(
  fromStatus: string,
  toStatus: string,
  resolvedBy?: string,
  types?: string[]
): Promise<number> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const whereCond = types && types.length
    ? and(eq(a.status, fromStatus), inArray(a.alert_type, types))
    : eq(a.status, fromStatus);
  if (toStatus === 'resolved' || toStatus === 'dismissed') {
    const nowS = Math.floor(Date.now() / 1000);
    const result = await db
      .update(a)
      .set({ status: toStatus, resolved_at: nowS, resolved_by: resolvedBy || null })
      .where(whereCond);
    return rowsAffected(result);
  } else {
    const result = await db.update(a).set({ status: toStatus }).where(whereCond);
    return rowsAffected(result);
  }
}

export async function deleteClosedAlerts(): Promise<number> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const result = await db.delete(a).where(inArray(a.status, ['resolved', 'dismissed']));
  return rowsAffected(result);
}

export async function insertAlert(alert: Omit<Alert, 'generated_at' | 'resolved_at' | 'resolved_by' | 'status'>): Promise<void> {
  const db = await getTypedClient();
  const a = schema.alerts;
  await db.insert(a).values({
    id: alert.id,
    user_id: alert.user_id,
    alert_type: alert.alert_type,
    severity: alert.severity,
    title: alert.title,
    explanation: alert.explanation,
    // Policy A write inverse: parse the JSON string to a JS value for pg's
    // jsonb codec.
    raw_evidence: textToJsonValue(alert.raw_evidence) as never,
  });
}
