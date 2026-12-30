// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Joins a sign-in account to the activity record with the same email, whatever capitals either side
// uses. Claude's telemetry links the accounts it finds; one an admin added by hand for somebody who
// only uses ChatGPT or Codex had no link, so its department reached neither their figures nor who
// may read their prompts.
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { bestRecordFirst, userIdByEmail } from '@/lib/db/user-by-email';

type Writer = Pick<Awaited<ReturnType<typeof getTypedClient>>, 'select' | 'update'>;

/** The email's own record, or null when it has none or an admin merged the email into somebody else: their activity goes there. */
export async function ownRecordId(client: Writer, email: string): Promise<string | null> {
  const i = schema.otelIdentityAliases;
  const merged = await client.select({ id: i.user_id }).from(i).where(eq(i.email, email.trim().toLowerCase())).limit(1);
  return merged.length > 0 ? null : userIdByEmail(client, email.trim());
}

/**
 * Links the account with this email to `userId`, when that is the email's own record. Never changes
 * the department anybody counts in: where the record names a different one from the account, or the
 * person has another account, it is left until an admin changes its department, which links it. An account
 * that names one gives it to a record that names none.
 */
export async function linkLoginQuietly(client: Writer, email: string, userId: string): Promise<void> {
  const a = schema.adminUsers;
  const u = schema.users;
  const [linked] = await client.update(a).set({ linked_cowork_user_id: userId })
    .where(and(eq(a.email, email.trim().toLowerCase()), isNull(a.linked_cowork_user_id), sql`EXISTS (
      SELECT 1 FROM users u WHERE u.id = ${userId} AND lower(u.email) = lower(${a.email})
        AND (COALESCE(btrim(u.department), '') = '' OR btrim(u.department) = btrim(${a.department})))
      AND NOT EXISTS (SELECT 1 FROM admin_users other WHERE other.linked_cowork_user_id = ${userId})`))
    .returning({ department: a.department, source: a.department_source });
  if (linked?.department) {
    await client.update(u).set({ department: linked.department, department_source: linked.source })
      .where(and(eq(u.id, userId), sql`COALESCE(btrim(${u.department}), '') = ''`));
  }
}

/** Links this account to its email's own record, because an admin is setting its department now. Returns the record's id and department. */
export async function linkLoginToOwnRecord(client: Writer, account: { id: string; email: string }): Promise<{ id: string; department: string | null } | null> {
  const a = schema.adminUsers;
  const u = schema.users;
  const userId = await ownRecordId(client, account.email);
  if (!userId) return null;
  await client.update(a).set({ linked_cowork_user_id: userId }).where(and(eq(a.id, account.id), isNull(a.linked_cowork_user_id)));
  const [record] = await client.select({ id: u.id, department: u.department }).from(u).where(eq(u.id, userId)).limit(1);
  return record ?? null;
}

/** For each account not linked yet, the record a change of its department would link it to: ownRecordId for all of them at once. */
export async function recordsToJoin(client: Awaited<ReturnType<typeof getTypedClient>>): Promise<Map<string, string>> {
  const a = schema.adminUsers;
  const u = schema.users;
  const i = schema.otelIdentityAliases;
  const rows = await client.selectDistinctOn([a.id], { account: a.id, person: u.id }).from(a)
    .innerJoin(u, sql`lower(${u.email}) = lower(${a.email})`)
    .leftJoin(i, eq(i.email, a.email))
    .where(and(isNull(a.linked_cowork_user_id), isNull(i.email)))
    .orderBy(a.id, bestRecordFirst());
  return new Map(rows.map(r => [r.account, r.person]));
}
