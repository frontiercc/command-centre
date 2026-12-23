// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Database reads over long lists of ids, split into batches.
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';

const CHUNK = 20_000;

export type Client = Awaited<ReturnType<typeof getTypedClient>>;

/** `arr` in parts of at most `size`. */
export function chunks<T>(arr: T[], size = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export async function inChunks<T, R>(ids: T[], fn: (part: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  // One row at a time: spreading a part's rows into push() passes each row as an argument, which
  // overflows the call stack once a part returns more than about a hundred thousand rows.
  for (const part of chunks(ids)) for (const row of await fn(part)) out.push(row);
  return out;
}

/**
 * SQL: the column is one of `ids`, sent as one array value. A list with a value per id takes the
 * hub longer to write out than Postgres takes to answer it.
 */
export function anyOf(column: SQLWrapper, ids: string[]): SQL {
  return sql`${column} = ANY(${sql.param(ids)}::text[])`;
}
