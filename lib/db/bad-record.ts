// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether a database error is about the record being written, not the database:
 * SQLSTATE class 22 (a value PostgreSQL cannot hold), 23 (a constraint) or 54
 * (too big). Writing the same record again fails the same way, so a sync skips
 * it, says so and carries on; anything else (a lost connection, a timeout) is
 * worth retrying from the same place.
 *
 * Returns PostgreSQL's own words, never the query: Drizzle's message carries
 * the query's values, which here are people's prompts. Null for other errors.
 */
export function badRecordReason(err: unknown): string | null {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 4; depth++) {
    const { code, message, cause } = cur as { code?: unknown; message?: unknown; cause?: unknown };
    if (typeof code === 'string' && /^(22|23|54)[0-9A-Z]{3}$/.test(code)) return `${String(message ?? 'refused by the database').split('\n')[0]} (${code})`;
    cur = cause;
  }
  return null;
}

/** An error's text for a sync's error list, without the values of a failed query. */
export function syncErrorText(err: unknown): string {
  const bad = badRecordReason(err);
  if (bad) return bad;
  const e = err as { message?: string; cause?: { message?: string } } | null;
  if (e?.message?.startsWith('Failed query:')) return `database error: ${e.cause?.message ?? 'no reason given'}`;
  return err instanceof Error ? err.message : String(err);
}

/** Any text with a failed query's values cut out, for text that is stored or shown. */
export function withoutQueryValues(text: string): string {
  return text.replace(/Failed query:[\s\S]*/, 'Database query failed (the query and its values are left out)');
}
