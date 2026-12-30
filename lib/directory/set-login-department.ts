// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// "Set dept" on Access & Keys. Who may read somebody's prompts, and every department figure, go by the
// oldest of their sign-in accounts that names a department, so every account of theirs that names one
// changes together, and their activity record with them, whichever was clicked. As User Insights does.
import { eq, inArray } from 'drizzle-orm';
import { updateAdminDepartment, type AdminUserRow } from '@/lib/db/admin-queries';
import { getTypedClient } from '@/lib/db/client';
import { linkLoginToOwnRecord } from '@/lib/db/link-login';
import { schema } from '@/lib/db/schema';
import { accountsToChange } from '@/lib/directory/department-accounts';
import { tidyDepartment } from '@/lib/directory/department-rules';
import { departmentAsSpelled } from '@/lib/directory/department-spelling';
import { recordManualDepartment } from '@/lib/directory/department-sync';

/**
 * Returns the department stored and the ids of the accounts whose department changed. Saving the one
 * the account already has, or none for one with none, does nothing: it neither confirms a department
 * only the person's own computer sent, nor takes one away from their other account or their record.
 */
export async function setLoginDepartment(target: AdminUserRow, wanted: string | null): Promise<{ department: string | null; changed: string[] }> {
  const client = await getTypedClient();
  const a = schema.adminUsers;
  const typed = tidyDepartment(wanted);
  if (typed === tidyDepartment(target.department)) {
    // Stored with a stray space: tidied, which is not a change.
    if (typed && target.department !== typed) await client.update(a).set({ department: typed }).where(eq(a.id, target.id));
    return { department: typed || null, changed: [] };
  }
  const differs = (d: string | null | undefined, from: string | null) => tidyDepartment(d) !== tidyDepartment(from);

  // An account added by hand is joined to its person first, or their record keeps the old department.
  const joined = target.linked_cowork_user_id ? null : await linkLoginToOwnRecord(client, target);
  const person = target.linked_cowork_user_id ?? joined?.id ?? null;
  const logins = person
    ? await client.select({ id: a.id, department: a.department, createdAt: a.created_at }).from(a).where(eq(a.linked_cowork_user_id, person))
    : [];

  // In the spelling already in use.
  const department = await departmentAsSpelled(typed, { userId: person, accountIds: [target.id, ...logins.map(l => l.id)] });

  const own = { id: target.id, department: target.department ?? null };
  // Only those that change: one already there is not touched, or this would confirm a department
  // nobody has confirmed for it.
  const changed = [own, ...accountsToChange(logins).filter(l => l.id !== target.id)].filter(t => differs(t.department, department));
  if (changed.length === 0) return { department, changed: [] };
  for (const t of changed) await updateAdminDepartment(t.id, department);
  // Set by hand: department sync leaves it alone until an admin returns it to the directory.
  await recordManualDepartment({ adminUserId: target.id, userIds: person ? [person] : [], from: changed[0].department, to: department });
  await client.update(a).set({ department_source: 'manual' }).where(inArray(a.id, changed.map(t => t.id)));
  return { department, changed: changed.map(t => t.id) };
}
