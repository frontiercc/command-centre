// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People: list, look up, deactivate and count the active ones.
import { desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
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

export async function getUsers(limit: number = 500, includeDeactivated = false): Promise<User[]> {
  const db = await getTypedClient();
  const t = schema.users;
  const rows = includeDeactivated
    ? await db.select().from(t).orderBy(desc(t.last_seen_at)).limit(limit)
    : await db.select().from(t).where(isNull(t.deactivated_at)).orderBy(desc(t.last_seen_at)).limit(limit);
  return rows as User[];
}

export async function getDeactivatedUsers(): Promise<User[]> {
  const db = await getTypedClient();
  const t = schema.users;
  const rows = await db.select().from(t).where(isNotNull(t.deactivated_at)).orderBy(desc(t.deactivated_at));
  return rows as User[];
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
