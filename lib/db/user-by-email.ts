// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The activity record (users.id) for an email, whatever capitals either side uses.
// users.email is plain text, so two spellings of one address can both be stored. Then the
// spelling asked for wins, else the one seen last. Every lookup by email asks here, so telemetry
// is stored under the same record its owner is shown.
import { sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';

type Reader = Pick<Awaited<ReturnType<typeof getTypedClient>>, 'select'>;

export async function userIdByEmail(client: Reader, email: string): Promise<string | null> {
  const u = schema.users;
  const rows = await client.select({ id: u.id }).from(u)
    .where(sql`lower(${u.email}) = lower(${email})`)
    .orderBy(sql`(${u.email} = ${email}) desc, ${u.last_seen_at} desc nulls last, ${u.id}`)
    .limit(1);
  return rows[0]?.id ?? null;
}
