// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Small helpers used by more than one of the query modules.
import { isNull, or, sql } from 'drizzle-orm';
import { schema } from '../schema';

// ─── Phase 3 helpers (shared by converted functions) ───────────────────────

/**
 * Affected-row count for UPDATE/DELETE. node-postgres's driver resolves
 * `db.update()/delete()` to the raw pg `QueryResult` (`.rowCount`).
 */
export function rowsAffected(result: unknown): number {
  const r = result as { rowCount?: number | null };
  return r.rowCount ?? 0;
}

/**
 * Leaves out Claude Chat prompts (surface 'chat'), so figures that counted
 * Cowork and Code rows before Claude Chat moved into cowork_messages
 * (migration 0041) keep their meaning.
 */
export function excludeClaudeChat(cm: typeof schema.coworkMessages) {
  return or(isNull(cm.surface), sql`${cm.surface} <> 'chat'`);
}
