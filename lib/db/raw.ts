// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Raw SQL reads through the Drizzle client (or a transaction): the rows of a sql`...` query,
// typed by the caller. Postgres returns int8 and numeric columns as strings, so type them so.
interface RawClient {
  execute: (query: unknown) => Promise<{ rows: unknown[] }>;
}

export async function rawAll<T>(client: unknown, query: unknown): Promise<T[]> {
  const res = await (client as RawClient).execute(query);
  return res.rows as T[];
}

/** The first row, or undefined when there is none. */
export async function rawGet<T>(client: unknown, query: unknown): Promise<T | undefined> {
  return (await rawAll<T>(client, query))[0];
}
