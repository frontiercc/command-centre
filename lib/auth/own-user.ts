// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Which activity record (users.id) belongs to the signed-in person: the one linked to their
// account, else the one with the same email. Null when they have neither. Every page and route
// that shows people "their own" data asks here.
import { eq } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import type { AdminSessionResult } from '@/lib/auth/admin-auth';

export async function ownUserId(session: Pick<AdminSessionResult, 'userId' | 'email'>): Promise<string | null> {
  const client = await getTypedClient();
  const linked = session.userId
    ? await client.select({ id: schema.adminUsers.linked_cowork_user_id }).from(schema.adminUsers)
      .where(eq(schema.adminUsers.id, session.userId)).limit(1)
    : [];
  if (linked[0]?.id) return linked[0].id;
  const byEmail = session.email
    ? await client.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, session.email)).limit(1)
    : [];
  return byEmail[0]?.id ?? null;
}
