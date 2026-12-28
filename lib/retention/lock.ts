// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * One retention clean-up at a time, across every copy of the Hub: the daily job and
 * "Run cleanup now" would otherwise copy and delete the same rows side by side.
 *
 * A Postgres advisory lock on a connection of its own, never one from the pool: a first run with
 * archiving on can take a long time, and holding a pool connection that long would leave a hub with
 * CCC_PG_POOL_MAX=1 none to work with. Postgres lets go of the lock when the connection ends, so a
 * Hub that stops half-way never leaves it held.
 */
import type { Client as PgClient } from 'pg';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { pgConnectionConfig, type DrizzleClient } from '@/lib/db/client';
import { pgSchema } from '@/lib/db/schema.pg';
import { advisoryLockKey } from '@/lib/db/scheduler-lock';

/** Distinct from the migration and scheduler locks (lib/db/); never reuse any of them. */
export const RETENTION_LOCK_ID = 4_726_301_180_000_003;

/** The clean-up did not start, or stopped before removing anything, for a reason that is not a failure. */
export class CleanupNotRunError extends Error {
  constructor(readonly reason: 'already_running' | 'scheduler_stopped') {
    super(reason === 'already_running' ? 'A clean-up is already running.' : 'The clean-up stopped before removing anything, because this copy of the Hub no longer runs the scheduled jobs.');
    this.name = 'CleanupNotRunError';
  }
}

/** Often enough that a firewall never sees the connection idle during a long copy. */
const PING_EVERY_MS = 30_000;
/** No answer in this long counts as a dead connection. */
const ANSWER_WITHIN_MS = 10_000;
/** The same for reading one page of records. */
const READ_WITHIN_MS = 120_000;

/** A connection outside the pool. */
async function connect(queryTimeoutMs: number): Promise<PgClient> {
  const { Client } = await import('pg');
  const conn = new Client({ ...pgConnectionConfig(), keepAlive: true, connectionTimeoutMillis: ANSWER_WITHIN_MS, query_timeout: queryTimeoutMs });
  // Without a listener, a connection lost while idle would stop the whole process.
  conn.on('error', () => {});
  try {
    await conn.connect();
  } catch (err) {
    await close(conn);
    throw err;
  }
  return conn;
}

/** Closes a connection without waiting on one that no longer answers. */
async function close(conn: PgClient): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<void>(resolve => { timer = setTimeout(resolve, ANSWER_WITHIN_MS / 2); });
  await Promise.race([conn.end().catch(() => {}), gaveUp]);
  clearTimeout(timer);
  // node-postgres types leave the socket out; ending it is all that is left for a dead connection.
  (conn as unknown as { connection?: { stream?: { destroy(): void } } }).connection?.stream?.destroy();
}

/**
 * Runs `fn` under the lock, or throws CleanupNotRunError. `stillHeld` answers within
 * ANSWER_WITHIN_MS, and says no once the lock has been lost, even if the database is back since.
 */
export async function withRetentionLock<T>(fn: (stillHeld: () => Promise<boolean>) => Promise<T>, pingEveryMs = PING_EVERY_MS): Promise<T> {
  const conn = await connect(ANSWER_WITHIN_MS);
  let pinging: NodeJS.Timeout | undefined;
  try {
    const { rows } = await conn.query('SELECT pg_try_advisory_lock($1) AS ok', [RETENTION_LOCK_ID]);
    if (rows[0]?.ok !== true) throw new CleanupNotRunError('already_running');
    const { classid, objid } = advisoryLockKey(RETENTION_LOCK_ID);
    let lost = false;
    // Asks whether THIS session still owns the lock, as the scheduler's heartbeat does.
    const askOnce = async () => {
      const held = await conn.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND classid = $1 AND objid = $2 AND objsubid = 1 AND pid = pg_backend_pid()`, [classid, objid])
        .then(r => r.rows.length === 1, () => false);
      if (!held) lost = true;
      return held;
    };
    // One question at a time: a connection runs one query at once.
    let asking: Promise<boolean> | null = null;
    const stillHeld = async () => (lost ? false : (asking ??= askOnce().finally(() => { asking = null; })));
    pinging = setInterval(() => { void stillHeld(); }, pingEveryMs);
    return await fn(stillHeld);
  } finally {
    clearInterval(pinging);
    await close(conn);
  }
}

/** Whether any copy of the Hub is cleaning up at this moment. */
export async function cleanupIsRunning(db: Pick<DrizzleClient, 'execute'>): Promise<boolean> {
  const { classid, objid } = advisoryLockKey(RETENTION_LOCK_ID);
  const r = await db.execute(sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND classid = ${classid} AND objid = ${objid} AND objsubid = 1
    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
  return r.rows.length > 0;
}

/**
 * Runs `fn` on a database connection of its own, for reading what the delete's open transaction has
 * removed but not yet made final. Never the pool's: with CCC_PG_POOL_MAX=1 the transaction has the only one.
 */
export async function withOwnConnection<T>(fn: (db: DrizzleClient) => Promise<T>): Promise<T> {
  // A limit on each query, so a dead connection cannot hold the transaction open.
  const conn = await connect(READ_WITHIN_MS);
  try {
    return await fn(drizzle(conn, { schema: pgSchema }) as unknown as DrizzleClient);
  } finally {
    await close(conn);
  }
}
