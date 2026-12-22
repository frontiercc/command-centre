// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Raw SQL through the Drizzle client (or a transaction): the rows of a sql`...` query, typed by
// the caller, or a statement run for what it does. The one place the client is cast for
// it. Postgres returns int8 and numeric columns as strings, so type them so.
interface RawClient {
  execute: (query: unknown) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
}
/** A client or a transaction. Typed, so passing the promise of one is a compile error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Executes = { execute: (query: any) => unknown };

export async function rawAll<T>(client: Executes, query: unknown): Promise<T[]> {
  const res = await (client as RawClient).execute(query);
  return res.rows as T[];
}

/** The first row, or undefined when there is none. */
export async function rawGet<T>(client: Executes, query: unknown): Promise<T | undefined> {
  return (await rawAll<T>(client, query))[0];
}

/** A statement run for what it does; answers the number of rows it changed. */
export async function rawRun(client: Executes, query: unknown): Promise<number> {
  return (await (client as RawClient).execute(query)).rowCount ?? 0;
}
