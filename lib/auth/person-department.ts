// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The department on a person's activity record, for the Skills and Connectors Board's department rule:
// not one that only their own computer has named.
import { and, eq, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';

export async function confirmedPersonDepartment(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const u = schema.users;
  const [row] = await (await getTypedClient()).select({ department: u.department }).from(u)
    .where(and(eq(u.id, userId), sql`${u.department_source} IS DISTINCT FROM 'telemetry'`));
  return row?.department ?? null;
}
