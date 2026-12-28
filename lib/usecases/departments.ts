// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The departments people are in, by their sign-in account or their activity record: what a use
// case's departments are chosen from.
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { matchDepartments } from '@/lib/usecases/department-names';

export async function realDepartments(): Promise<string[]> {
  const rows = await rawAll<{ d: string }>(await getTypedClient(), sql`
    SELECT TRIM(department) AS d FROM users WHERE TRIM(department) <> ''
    UNION SELECT TRIM(department) FROM admin_users WHERE TRIM(department) <> ''`);
  return rows.map(r => r.d).sort((a, b) => a.localeCompare(b));
}

/** Names as saved on a use case: the real spelling where there is one, else as given. */
export async function inRealSpelling(names: unknown): Promise<string[]> {
  if (!Array.isArray(names) || names.length === 0) return [];
  const { known, unknown } = matchDepartments(names.filter((n): n is string => typeof n === 'string'), await realDepartments());
  return [...known, ...unknown];
}
