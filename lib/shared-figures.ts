// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Finished page figures in Postgres, so every copy of the Hub shares one set and a restart starts
// with the last ones. lib/kept-figures.ts decides which pages are shared and when to build; this
// file only stores, reads and clears.
//
// Clearing (a person erased, a month closed) must reach what other copies hold in memory. Each
// clear takes the next number in a sequence, and everything built carries the number it started
// under (`seq`): anything older than a clear of its key is never shown or saved. A clear and a save
// cannot overlap: a save takes the shared side of one advisory lock and a clear the exclusive side.
//
// A row belongs to one build of the app, so a new version never reads figures shaped by an old one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize } from 'node:v8';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { and, eq, gt, gte, lt, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { rawAll, rawGet, rawRun, type Executes } from '@/lib/db/raw';
import { withTx } from '@/lib/db/with-tx';

/** Figures older than this are never read, and are deleted: after a long stop, a page is built afresh. */
export const SHARED_USABLE_MS = 2 * 60 * 60 * 1000;
/** Advisory lock: saves share it, a clear holds it alone. */
const LOCK = 740074;

const zip = promisify(gzip);
const unzip = promisify(gunzip);

/** What identifies this build of the app: every copy running the same image has the same one. */
const BUILD = (() => {
  try { return readFileSync(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').trim(); } catch { return 'dev'; }
})();

/** Every clear so far, by key prefix, and the newest number. */
export interface Clears { latest: number; byPrefix: Array<[prefix: string, seq: number]> }

export interface SharedEntry { value: unknown; computedAt: number; seq: number }

export interface SharedStore {
  clears(): Promise<Clears>;
  /** The saved figures, when they were worked out later than `after`. */
  read(key: string, now: number, after: number): Promise<SharedEntry | null>;
  save(key: string, entry: { bytes: Buffer; computedAt: number; seq: number }): Promise<void>;
  clear(prefix: string): Promise<void>;
  prune(now: number): Promise<void>;
}

async function clears(): Promise<Clears> {
  const rows = await (await getTypedClient()).select().from(schema.figureClears);
  const byPrefix = rows.map(r => [r.prefix, Number(r.seq)] as [string, number]);
  return { latest: Math.max(0, ...byPrefix.map(([, seq]) => seq)), byPrefix };
}

async function read(key: string, now: number, after: number): Promise<SharedEntry | null> {
  const t = schema.sharedFigures;
  const [row] = await (await getTypedClient()).select().from(t)
    .where(and(eq(t.key, key), eq(t.build, BUILD), gte(t.computed_at, now - SHARED_USABLE_MS), gt(t.computed_at, after)));
  if (!row) return null;
  return { value: deserialize(await unzip(row.value)), computedAt: Number(row.computed_at), seq: Number(row.seq) };
}

async function save(key: string, entry: { bytes: Buffer; computedAt: number; seq: number }): Promise<void> {
  const value = await zip(entry.bytes, { level: 1 });
  await withTx(await getTypedClient(), async (tx) => {
    const lock = await rawGet<{ ok: boolean }>(tx, sql`SELECT pg_try_advisory_xact_lock_shared(${LOCK}) AS ok`);
    if (!lock?.ok) return; // being cleared at this moment: what was built is already out of date
    await rawRun(tx, sql`
      INSERT INTO shared_figures (key, build, value, computed_at, seq)
      SELECT ${key}, ${BUILD}, ${value}, ${entry.computedAt}, ${entry.seq}
       WHERE NOT EXISTS (SELECT 1 FROM figure_clears WHERE seq > ${entry.seq} AND starts_with(${key}, prefix))
      ON CONFLICT (key, build) DO UPDATE
        SET value = excluded.value, computed_at = excluded.computed_at, seq = excluded.seq
        WHERE shared_figures.computed_at <= excluded.computed_at`);
  });
}

/**
 * Clears every figure whose key starts with `prefix` ('' for all), on every copy of the Hub. Inside
 * the transaction that made them wrong, so the two happen together.
 */
export async function clearSharedFigures(tx: Executes, prefix: string): Promise<void> {
  await rawAll(tx, sql`SELECT pg_advisory_xact_lock(${LOCK})`);
  await rawRun(tx, sql`INSERT INTO figure_clears (prefix) VALUES (${prefix}) ON CONFLICT (prefix) DO UPDATE SET seq = DEFAULT`);
  await rawRun(tx, sql`DELETE FROM shared_figures WHERE starts_with(key, ${prefix})`);
}

async function clear(prefix: string): Promise<void> {
  await withTx(await getTypedClient(), tx => clearSharedFigures(tx, prefix));
}

async function prune(now: number): Promise<void> {
  const t = schema.sharedFigures;
  await (await getTypedClient()).delete(t).where(lt(t.computed_at, now - SHARED_USABLE_MS));
}

export const sharedFigures: SharedStore = { clears, read, save, clear, prune };
