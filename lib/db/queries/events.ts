// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Compliance events and OpenTelemetry tool events.
import { and, desc, eq, gte, isNotNull, lte, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText } from '../json';
import { departmentMembersSql, personDepartment, readPersonDepartments } from '@/lib/pulse/department-members';

export interface ComplianceEvent {
  id: string;
  user_id: string;
  department: string | null;
  event_type: string;
  surface: string;
  content_preview: string | null;
  metadata: string | null; // JSON string
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
}

export interface OtelEvent {
  id: string;
  user_id: string;
  session_id: string | null;
  tool_name: string | null;
  tool_input: string | null; // JSON string
  token_usage: string | null; // JSON string
  file_paths: string | null; // JSON string
  duration_ms: number | null;
  occurred_at: number;
  ingested_at: number;
  event_type: string | null;
  source: string | null;
  surface: string | null;
}

// ─── Compliance Events ────────────────────────────────────────────────────

export interface EventFilters {
  surface?: string;
  userId?: string;
  department?: string;
  flaggedOnly?: boolean;
  dateFrom?: number; // Unix timestamp
  dateTo?: number;
  /** Free text: an exact id when UUID-shaped, else content, or the person's name, email or id (case-insensitive). */
  search?: string;
  limit?: number;
  offset?: number;
}

const EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getComplianceEvents(filters: EventFilters = {}): Promise<ComplianceEvent[]> {
  const db = await getTypedClient();
  const ce = schema.complianceEvents;
  const u = schema.users;
  const au = schema.adminUsers;

  const conditions = [];
  if (filters.surface) conditions.push(eq(ce.surface, filters.surface));
  if (filters.userId) conditions.push(eq(ce.user_id, filters.userId));
  if (filters.department) conditions.push(sql`${ce.user_id} IN (${departmentMembersSql(filters.department)})`);
  if (filters.flaggedOnly) conditions.push(eq(ce.flagged, 1));
  if (filters.dateFrom) conditions.push(gte(ce.occurred_at, filters.dateFrom));
  if (filters.dateTo) conditions.push(lte(ce.occurred_at, filters.dateTo));
  // Same rule as the Audit Log's other sources (app/api/events/route.ts).
  if (filters.search) {
    if (EVENT_ID_RE.test(filters.search)) {
      conditions.push(eq(ce.id, filters.search));
    } else {
      const like = `%${filters.search}%`;
      conditions.push(sql`(${ce.content_preview} ILIKE ${like} OR ${ce.user_id} ILIKE ${like}
        OR ${u.display_name} ILIKE ${like} OR ${u.email} ILIKE ${like}
        OR EXISTS (SELECT 1 FROM admin_users login_name WHERE login_name.linked_cowork_user_id = ${ce.user_id} AND login_name.display_name ILIKE ${like}))`);
    }
  }
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const limit = filters.limit || 100;
  const offset = filters.offset || 0;

  // Resolve the raw compliance_events.user_id (a UUID) to a display name the
  // same way every other audit builder does (getCoworkEventsForAudit /
  // getSkillConnectorEventsForAudit in app/api/events/route.ts): admin_users
  // (linked_cowork_user_id) wins over the plain users row, so an admin's
  // chosen display name takes precedence over the auto-captured one. One
  // account a person, so nobody's events are listed twice: with two, the one
  // loginJoinSql (lib/pulse/department-members.ts) picks.
  const login = db.selectDistinctOn([au.linked_cowork_user_id], { person: au.linked_cowork_user_id, display_name: au.display_name })
    .from(au).where(isNotNull(au.linked_cowork_user_id))
    .orderBy(au.linked_cowork_user_id, sql`(COALESCE(${au.department}, '') = '')`, au.created_at, au.id)
    .as('login');
  const rows = await db
    .select({
      event: ce,
      userDisplayName: sql<string | null>`COALESCE(${login.display_name}, ${u.display_name})`,
    })
    .from(ce)
    .leftJoin(u, eq(ce.user_id, u.id))
    .leftJoin(login, eq(login.person, ce.user_id))
    .where(where)
    .orderBy(desc(ce.occurred_at), sql`${ce.id} COLLATE "C" DESC`)
    .limit(limit)
    .offset(offset);
  const departments = await readPersonDepartments(db, [...new Set(rows.flatMap(r => r.event.user_id ?? []))]);

  // Policy A: metadata normalised to a JSON string.
  // user_id is resolved to the display name when one is found (matching the
  // cowork/skill audit builders); falls back to the raw stored id otherwise.
  return rows.map((r) => ({
    ...r.event,
    user_id: r.userDisplayName || r.event.user_id,
    department: departments.get(r.event.user_id ?? '') ?? null,
    metadata: jsonToText(r.event.metadata),
  })) as ComplianceEvent[];
}

export async function getComplianceEventById(id: string): Promise<ComplianceEvent | undefined> {
  const db = await getTypedClient();
  const ce = schema.complianceEvents;
  const [event] = await db.select().from(ce).where(eq(ce.id, id)).limit(1);
  if (!event) return undefined;
  return {
    ...event,
    department: event.user_id ? await personDepartment(db, event.user_id) : null,
    metadata: jsonToText(event.metadata),
  } as ComplianceEvent;
}

export async function getEventsLast24h(): Promise<number> {
  const db = await getTypedClient();
  const dayAgo = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  const ce = schema.complianceEvents;
  const cm = schema.coworkMessages;

  // cowork_messages holds every prompt, Claude Chat included (surface 'chat').
  const [complianceRows, coworkRows] = await Promise.all([
    db.select({ count: sql<number | string>`count(*)` }).from(ce).where(gte(ce.ingested_at, dayAgo)),
    db.select({ count: sql<number | string>`count(*)` }).from(cm).where(gte(cm.ingested_at, dayAgo)),
  ]);

  return Number(complianceRows[0]?.count ?? 0) + Number(coworkRows[0]?.count ?? 0);
}

/** The newest `limit`; with `receivedAfter`, of those that reached Command Centre after it, however old. */
export async function getRecentComplianceEvents(limit: number = 100, receivedAfter?: number): Promise<ComplianceEvent[]> {
  const db = await getTypedClient();
  const ce = schema.complianceEvents;
  const rows = await db.select().from(ce)
    .where(receivedAfter === undefined ? undefined : sql`COALESCE(${ce.ingested_at}, ${ce.occurred_at}) > ${receivedAfter}`)
    .orderBy(desc(ce.occurred_at)).limit(limit);
  return rows.map((r) => ({ ...r, metadata: jsonToText(r.metadata) })) as ComplianceEvent[];
}

// ─── OTel Events ──────────────────────────────────────────────────────────

// Policy A: tool_input/token_usage/file_paths normalised to a JSON string.
function normaliseOtelEventRow<T extends { tool_input: unknown; token_usage: unknown; file_paths: unknown }>(
  r: T
): OtelEvent {
  return {
    ...r,
    tool_input: jsonToText(r.tool_input),
    token_usage: jsonToText(r.token_usage),
    file_paths: jsonToText(r.file_paths),
  } as unknown as OtelEvent;
}

export async function getOtelEvents(filters: EventFilters = {}): Promise<OtelEvent[]> {
  const db = await getTypedClient();
  const oe = schema.otelEvents;

  const conditions = [];
  if (filters.userId) conditions.push(eq(oe.user_id, filters.userId));
  if (filters.dateFrom) conditions.push(gte(oe.occurred_at, filters.dateFrom));
  if (filters.dateTo) conditions.push(lte(oe.occurred_at, filters.dateTo));
  const where = conditions.length > 0 ? and(...conditions) : undefined;

  const limit = filters.limit || 100;
  const offset = filters.offset || 0;

  const rows = await db
    .select()
    .from(oe)
    .where(where)
    .orderBy(desc(oe.occurred_at))
    .limit(limit)
    .offset(offset);

  return rows.map(normaliseOtelEventRow);
}

export async function getRecentOtelEvents(limit: number = 100, receivedAfter?: number): Promise<OtelEvent[]> {
  const db = await getTypedClient();
  const oe = schema.otelEvents;
  const rows = await db.select().from(oe)
    .where(receivedAfter === undefined ? undefined : sql`COALESCE(${oe.ingested_at}, ${oe.occurred_at}) > ${receivedAfter}`)
    .orderBy(desc(oe.occurred_at)).limit(limit);
  return rows.map(normaliseOtelEventRow);
}
