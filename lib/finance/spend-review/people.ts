// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Who a review is about: names, emails and departments.
import { eq, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { loginOrder } from '@/lib/auth/colleague-department';
import { personDepartment, readPersonDepartments } from '@/lib/pulse/department-members';
import { bestRecordFirst } from '@/lib/db/user-by-email';
import { type Client, inChunks, anyOf } from '@/lib/finance/spend-review/batches';

/** A name or department, or null when blank: an empty admin_users value must not hide the users row's. */
function filled(v: string | null | undefined): string | null {
  return v && v.trim() ? v : null;
}

export async function resolvePerson(client: Client, userId: string): Promise<{ displayName: string; email: string | null; department: string | null }> {
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await client.select({ email: u.email, display_name: u.display_name }).from(u).where(eq(u.id, userId)).limit(1);
  const adminRows = await client.select({ display_name: au.display_name }).from(au).where(eq(au.linked_cowork_user_id, userId)).orderBy(...loginOrder).limit(1);
  const email = userRows[0]?.email ?? null;
  return {
    displayName: filled(adminRows[0]?.display_name) ?? filled(userRows[0]?.display_name) ?? email ?? userId,
    email,
    department: filled(await personDepartment(client, userId)),
  };
}

/** Name, email and department for many users: the login account's name, the oldest that names a department, and the one department each counts in. */
export async function peopleById(client: Client, ids: string[]): Promise<Map<string, { displayName: string; email: string | null; department: string | null }>> {
  const out = new Map<string, { displayName: string; email: string | null; department: string | null }>();
  if (!ids.length) return out;
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await inChunks(ids, part => client.select({ id: u.id, email: u.email, display_name: u.display_name }).from(u).where(anyOf(u.id, part)));
  const adminRows = await inChunks(ids, part => client.select({ linked: au.linked_cowork_user_id, display_name: au.display_name }).from(au).where(anyOf(au.linked_cowork_user_id, part)).orderBy(...loginOrder));
  const departments = await readPersonDepartments(client, ids);
  const admin = new Map<string, { display_name: string | null }>();
  for (const r of adminRows) if (r.linked && !admin.has(r.linked)) admin.set(r.linked, r);
  for (const r of userRows) {
    const a = admin.get(r.id);
    out.set(r.id, { displayName: filled(a?.display_name) ?? filled(r.display_name) ?? r.email ?? r.id, email: r.email ?? null, department: filled(departments.get(r.id)) });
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
  const rows = await inChunks(wanted, part => client.select({ id: u.id, email: u.email }).from(u).where(anyOf(sql`lower(${u.email})`, part)).orderBy(bestRecordFirst()));
  for (const r of rows) if (r.email && !out.has(r.email.toLowerCase())) out.set(r.email.toLowerCase(), r.id);
  return out;
}
