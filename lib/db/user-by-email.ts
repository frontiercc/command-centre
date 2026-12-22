// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The activity record (users.id) for an email, whatever capitals either side uses.
// users.email is plain text, so two spellings of one address can both be stored. Every lookup
// then picks the same one, so telemetry is stored under the record its owner is shown.
import { sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';

type Reader = Pick<Awaited<ReturnType<typeof getTypedClient>>, 'select'>;

/**
 * ORDER BY for users rows, putting the one to use for an email first: the record linked to the
 * account with that email, else the lower-case spelling, else the one seen last.
 */
export function bestRecordFirst() {
  const u = schema.users;
  const a = schema.adminUsers;
  return sql`(EXISTS (SELECT 1 FROM ${a} WHERE ${a.linked_cowork_user_id} = ${u.id} AND lower(${a.email}::text) = lower(${u.email}))) DESC,
    (${u.email} = lower(${u.email})) DESC, ${u.last_seen_at} DESC NULLS LAST, ${u.id}`;
}

export async function userIdByEmail(client: Reader, email: string): Promise<string | null> {
  const u = schema.users;
  const rows = await client.select({ id: u.id }).from(u)
    .where(sql`lower(${u.email}) = lower(${email})`)
    .orderBy(bestRecordFirst())
    .limit(1);
  return rows[0]?.id ?? null;
}
