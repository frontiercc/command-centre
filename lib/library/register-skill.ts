// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { sql } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { anthropicSkillDescription, isKnownAnthropicSkill } from '@/lib/library/known-anthropic-skills';
import { resolveCodifiedSkillName } from '@/lib/library/codified-skill-name';

type TxClient = Awaited<ReturnType<typeof getTypedClient>>;

/**
 * The name a skill's use is stored under, with its S&C Board entry added if it has none.
 * Anthropic's own skills are published, since nobody in the organisation could claim them; the check
 * is on the name as sent. A skill codified from a use case already has its claimed entry. Everything
 * else starts unclaimed.
 */
export async function registerSkill(tx: TxClient, rawName: string, surface: 'cowork' | 'code'): Promise<string> {
  const anthropic = isKnownAnthropicSkill(rawName);
  const resolved = anthropic ? { name: rawName, codified: false } : await resolveCodifiedSkillName(tx, rawName);
  if (resolved.codified) return resolved.name;
  const now = Math.floor(Date.now() / 1000);
  const insert = tx.insert(schema.skillLibraryEntries).values({
    name: resolved.name, type: 'skill', surface,
    description: anthropic ? anthropicSkillDescription(resolved.name) : null,
    source: anthropic ? 'anthropic' : 'org', is_published: anthropic ? 1 : 0, created_at: now, updated_at: now,
  });
  if (anthropic) {
    // Its built-in description fills an entry that has none; an admin's own wording stays.
    await insert.onConflictDoUpdate({
      target: schema.skillLibraryEntries.name,
      set: {
        source: 'anthropic', is_published: 1, updated_at: sql`excluded.updated_at`,
        description: sql`COALESCE(${schema.skillLibraryEntries.description}, excluded.description)`,
      },
    });
  } else {
    await insert.onConflictDoNothing();
  }
  return resolved.name;
}
