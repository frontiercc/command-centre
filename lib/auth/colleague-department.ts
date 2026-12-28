// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether a contributor may open a colleague's page: the colleague is in the
 * contributor's own department. Their login account decides, the oldest that
 * names a department, as in every department figure
 * (lib/pulse/department-members.ts).
 *
 * Stricter than the figures in one way: a login account with no department on
 * it refuses, whatever the activity record or another account says, except
 * where `record` allows the activity record's to stand in for it.
 */
import { eq, sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/** Login accounts in the order the rule reads them: those naming a department first, oldest first. */
export const loginOrder = [
  sql`(COALESCE(${schema.adminUsers.department}, '') = '')`, schema.adminUsers.created_at, schema.adminUsers.id,
];

export async function isDepartmentColleague(
  client: TypedClient,
  userId: string,
  department: string,
  /** When the activity record's department counts: never, only with no login account, or also for an account whose department was never set. */
  record: 'never' | 'no-login' | 'login-unset',
): Promise<boolean> {
  const logins = await client
    .select({ department: schema.adminUsers.department })
    .from(schema.adminUsers)
    .where(eq(schema.adminUsers.linked_cowork_user_id, userId))
    .orderBy(...loginOrder);
  if (logins[0]?.department && logins[0].department !== department) return false;
  const unnamed = logins.filter(l => !l.department);
  if (logins.length > 0 && unnamed.length === 0) return true;
  // No login account, or one that names no department.
  if (record === 'never' || (logins.length > 0 && record !== 'login-unset') || unnamed.some(l => l.department !== null)) return false;
  const [own] = await client.select({ department: schema.users.department }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  return own?.department === department;
}
