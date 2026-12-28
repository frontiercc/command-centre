// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { productClause } from '@/lib/dashboard/product-sql';

/** Anthropic's reported cost lines that carry Claude Chat's cost, alone or with Cowork's. */
const CHAT_COST_LINES = new Set(['chat', 'chat_cowork_unified']);

/**
 * Whether anyone used Claude Chat in [start, end) while no figure gives its spend, so FinOps can say
 * it isn't included. Anthropic's reported cost gives one when it has a line for Chat.
 */
export async function chatLeftOut(start: number, end: number, reported: Array<{ product: string }>): Promise<boolean> {
  if (reported.some(p => CHAT_COST_LINES.has(p.product))) return false;
  const rows = await rawAll<{ used: boolean }>(await getTypedClient(), sql`
    SELECT EXISTS (
      SELECT 1 FROM cowork_messages
      WHERE ${sql.raw(productClause('claude_chat'))} AND message_type = 'cowork_user_message'
        AND occurred_at >= ${start} AND occurred_at < ${end}
    ) AS used
  `);
  return rows[0]?.used === true;
}
