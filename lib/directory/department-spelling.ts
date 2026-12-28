// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A department typed by an admin, in the spelling already in use when it differs only by capitals or
// spaces, so "ops " never becomes a second Ops. Server-only.
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { departmentKey, tidyDepartment } from './department-rules';

/**
 * The person being edited is left out (`userId`, `accountIds`), so the only person in a department
 * can still have its name respelled. Null for nothing typed.
 */
export async function departmentAsSpelled(typed: string | null | undefined, except: { userId?: string | null; accountIds?: string[] } = {}): Promise<string | null> {
  const name = tidyDepartment(typed);
  if (!name) return null;
  const db = await getTypedClient();
  const { rows } = await db.execute(sql`
    SELECT d, count(*) AS n FROM (
      SELECT department AS d FROM admin_users WHERE department IS NOT NULL AND id <> ALL(${sql.param(except.accountIds ?? [])}::text[])
      UNION ALL SELECT department AS d FROM users WHERE department IS NOT NULL AND id <> ${except.userId ?? ''}
      UNION ALL SELECT department AS d FROM department_roles
    ) x GROUP BY d ORDER BY n DESC, d`);
  const same = (rows as Array<{ d: string }>).map(r => tidyDepartment(r.d)).filter(d => departmentKey(d) === departmentKey(name));
  return same.includes(name) ? name : same[0] ?? name;
}
