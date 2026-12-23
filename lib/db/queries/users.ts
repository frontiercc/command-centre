// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People: list, look up, deactivate and count the active ones.
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { rawAll } from '@/lib/db/raw';

// ─── Type definitions ─────────────────────────────────────────────────────

export interface User {
  id: string;
  email: string;
  display_name: string | null;
  department: string | null;
  first_seen_at: number | null;
  last_seen_at: number | null;
  created_at: number;
  deactivated_at: number | null;
  deactivation_reason: string | null;
}

// ─── Users ────────────────────────────────────────────────────────────────

/** Everyone, most recently active first. */
export async function getUsers(includeDeactivated = false): Promise<User[]> {
  const db = await getTypedClient();
  const t = schema.users;
  const rows = await db.select().from(t)
    .where(includeDeactivated ? undefined : isNull(t.deactivated_at))
    .orderBy(desc(t.last_seen_at));
  return rows as User[];
}

export interface UsersPage {
  users: User[];
  /** Everyone who matches, across all pages. */
  total: number;
  /** The page returned: the last one when a later page was asked for. */
  page: number;
  pageSize: number;
}

export const USERS_PAGE_SIZE = 50;

/** One page of active or deactivated people, optionally those whose name or email contains `search`. */
export async function getUsersPage({ deactivated = false, search = '', page = 1 }: {
  deactivated?: boolean; search?: string; page?: number;
}): Promise<UsersPage> {
  const db = await getTypedClient();
  const t = schema.users;
  const term = search.trim().toLowerCase();
  const where = and(
    deactivated ? isNotNull(t.deactivated_at) : isNull(t.deactivated_at),
    term ? sql`position(${term} in lower(COALESCE(${t.display_name}, '') || ' ' || ${t.email})) > 0` : undefined,
  );
  const total = Number((await db.select({ n: sql<number | string>`COUNT(*)` }).from(t).where(where))[0]?.n ?? 0);
  const shown = Math.min(Math.max(1, page), Math.max(1, Math.ceil(total / USERS_PAGE_SIZE)));
  // The id settles ties, so nobody is on two pages or on none.
  const rows = await db.select().from(t).where(where)
    .orderBy(sql`${deactivated ? t.deactivated_at : t.last_seen_at} DESC NULLS LAST`, t.id)
    .limit(USERS_PAGE_SIZE).offset((shown - 1) * USERS_PAGE_SIZE);
  return { users: rows as User[], total, page: shown, pageSize: USERS_PAGE_SIZE };
}

export async function deactivateUser(id: string, reason: string): Promise<void> {
  const db = await getTypedClient();
  const t = schema.users;
  // App clock (Date.now()).
  await db
    .update(t)
    .set({ deactivated_at: Math.floor(Date.now() / 1000), deactivation_reason: reason })
    .where(eq(t.id, id));
}

export async function reactivateUser(id: string): Promise<void> {
  const db = await getTypedClient();
  const t = schema.users;
  await db.update(t).set({ deactivated_at: null, deactivation_reason: null }).where(eq(t.id, id));
}

export async function getUserById(id: string): Promise<User | undefined> {
  const db = await getTypedClient();
  const t = schema.users;
  const rows = await db.select().from(t).where(eq(t.id, id)).limit(1);
  return rows[0] as User | undefined;
}

export async function getActiveUsersThisWeek(): Promise<number> {
  const db = await getTypedClient();
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 24 * 60 * 60;
  // Count users active via last_seen_at OR with recent cowork_messages. The
  // derived table needs an alias — Postgres (ANSI-strict) rejects an unaliased
  // subquery in FROM, hence `AS active_users`.
  const query = sql`
    SELECT COUNT(DISTINCT id) as count FROM (
      SELECT id FROM users WHERE last_seen_at >= ${weekAgo}
      UNION
      SELECT DISTINCT user_id as id FROM cowork_messages WHERE user_id IS NOT NULL AND occurred_at >= ${weekAgo}
    ) AS active_users
  `;
  const rows = await rawAll<{ count: number | string }>(db, query);
  return Number(rows[0]?.count ?? 0);
}

export async function getActiveUsersLastWeek(): Promise<number> {
  const db = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const weekAgo = now - 7 * 24 * 60 * 60;
  const twoWeeksAgo = now - 14 * 24 * 60 * 60;
  // MUST mirror getActiveUsersThisWeek's definition over the prior 7-day band,
  // or the week-on-week delta is meaningless. The old version counted only
  // users whose LATEST last_seen_at fell in the band — anyone active in both
  // weeks was excluded from "last week" entirely (their last_seen_at had moved
  // forward), so the denominator was really "users who went quiet last week"
  // and the dashboard's WoW% read absurdly high (+900%).
  // cowork_messages carries the actual per-week
  // activity regardless of when the user was last seen overall.
  const query = sql`
    SELECT COUNT(DISTINCT id) as count FROM (
      SELECT id FROM users WHERE last_seen_at >= ${twoWeeksAgo} AND last_seen_at < ${weekAgo}
      UNION
      SELECT DISTINCT user_id as id FROM cowork_messages
       WHERE user_id IS NOT NULL AND occurred_at >= ${twoWeeksAgo} AND occurred_at < ${weekAgo}
    ) AS active_users
  `;
  const rows = await rawAll<{ count: number | string }>(db, query);
  return Number(rows[0]?.count ?? 0);
}
