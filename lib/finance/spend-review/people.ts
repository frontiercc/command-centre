// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Who a review is about: names, emails and departments.
import { eq, inArray, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { bestRecordFirst } from '@/lib/db/user-by-email';
import { type Client, inChunks } from '@/lib/finance/spend-review/batches';

/** A name or department, or null when blank: an empty admin_users value must not hide the users row's. */
function filled(v: string | null | undefined): string | null {
  return v && v.trim() ? v : null;
}

export async function resolvePerson(client: Client, userId: string): Promise<{ displayName: string; email: string | null; department: string | null }> {
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await client.select({ email: u.email, display_name: u.display_name, department: u.department }).from(u).where(eq(u.id, userId)).limit(1);
  const adminRows = await client.select({ display_name: au.display_name, department: au.department }).from(au).where(eq(au.linked_cowork_user_id, userId)).limit(1);
  const email = userRows[0]?.email ?? null;
  return {
    displayName: filled(adminRows[0]?.display_name) ?? filled(userRows[0]?.display_name) ?? email ?? userId,
    email,
    department: filled(adminRows[0]?.department) ?? filled(userRows[0]?.department),
  };
}

/** Name, email and department for many users (admin_users wins, as elsewhere). */
export async function peopleById(client: Client, ids: string[]): Promise<Map<string, { displayName: string; email: string | null; department: string | null }>> {
  const out = new Map<string, { displayName: string; email: string | null; department: string | null }>();
  if (!ids.length) return out;
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await inChunks(ids, part => client.select({ id: u.id, email: u.email, display_name: u.display_name, department: u.department }).from(u).where(inArray(u.id, part)));
  const adminRows = await inChunks(ids, part => client.select({ linked: au.linked_cowork_user_id, display_name: au.display_name, department: au.department }).from(au).where(inArray(au.linked_cowork_user_id, part)));
  const admin = new Map(adminRows.filter(r => r.linked).map(r => [r.linked!, r]));
  for (const r of userRows) {
    const a = admin.get(r.id);
    out.set(r.id, { displayName: filled(a?.display_name) ?? filled(r.display_name) ?? r.email ?? r.id, email: r.email ?? null, department: filled(a?.department) ?? filled(r.department) });
  }
  return out;
}

/** CCC user ids by lower-cased email, for joining Anthropic's members. */
export async function userIdsByEmail(emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set(emails.map(e => e.toLowerCase()))];
  if (!wanted.length) return out;
  const client = await getTypedClient();
  const u = schema.users;
  const rows = await inChunks(wanted, part => client.select({ id: u.id, email: u.email }).from(u).where(inArray(sql`lower(${u.email})`, part)).orderBy(bestRecordFirst()));
  for (const r of rows) if (r.email && !out.has(r.email.toLowerCase())) out.set(r.email.toLowerCase(), r.id);
  return out;
}
