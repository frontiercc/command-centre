// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Kept figures for the heavy pages: Work Pulse, Developer Pulse, the dashboard, the Users list and
// FinOps. These pages read every judged prompt, session and model call in their window, which
// grows with the hub, so working their figures out while someone waits took seconds.
//
// Each page's figures are kept here, keyed by everything they depend on (the vendor view, the
// window, the team, and the viewer where the figures differ by viewer). Who may see them is still
// decided on every request, before this cache is asked.
//
// Two things keep them current without anyone waiting:
//  - refreshKeptFigures(), run by the scheduler every REFRESH_EVERY_MS, rebuilds every view asked
//    for in the last ASKED_WITHIN_MS, plus the organisation-wide views registered with
//    keepWarm() so they are ready from start-up. A page is therefore at most a few minutes behind.
//  - Between refreshes, a kept result older than KEPT_FRESH_MS is still served at once and
//    rebuilt in the background (stale-while-revalidate), which covers an instance that does not
//    run the scheduler.
// One build per key at a time. A result with a part that failed to build is returned but never
// kept, so the next load tries again instead of showing "couldn't load" for five minutes.
//
// Several copies of the Hub: the organisation-wide pages (SHARED_VIEWS) are also saved in Postgres
// (lib/shared-figures.ts). A copy with nothing kept, or something out of date, takes what another
// copy built before building its own, and a restart starts with the last figures. Pages that differ
// by viewer stay in memory: some hold prompt text, which must never be saved a second time.
// forgetKeptFigures() reaches every copy: each request checks for a clear newer than what it kept.
// If the database cannot be read or written here, a copy works on its own.
import { serialize } from 'node:v8';
import type { Clears, SharedEntry, SharedStore } from '@/lib/shared-figures';

export const KEPT_FRESH_MS = 5 * 60 * 1000;
/** How long past its time a figure another copy built is still left to that copy to renew. */
const TAKEN_GRACE_MS = 3 * 60 * 1000;
/** How often the scheduler rebuilds kept figures. */
export const REFRESH_EVERY_MS = 5 * 60 * 1000;
/** A view nobody has asked for in this long stops being refreshed and is dropped. */
export const ASKED_WITHIN_MS = 24 * 60 * 60 * 1000;
/** Wall-clock budget for one refresh run; what is left is refreshed on the next run. */
const REFRESH_BUDGET_MS = 3 * 60 * 1000;
/** Bound on kept results and on the views refreshed: a handful of views and windows, times the teams, viewers and people reviewed. */
const MAX_ENTRIES = 800;

/**
 * The views saved in Postgres for every copy of the Hub, by key prefix. Only organisation-wide
 * figures: never a page built for one viewer (a person's own page, a department page, the executive
 * page), and none with prompt text, bar the names of scheduled tasks in Spend Review.
 */
const SHARED_VIEWS = [
  'dashboard:', 'stickiness:', 'org-summary:', 'code-org-summary:', 'code-ways:', 'pulse-users:', 'code-users:',
  'so-what-data:', 'so-what-finds:', 'coaching-figures:', 'code-coaching-figures:', 'hardly-used:',
  'chargeback:', 'finance-trend:', 'model-efficiency:', 'spend-review:index:', 'spend-review:finance-trend:',
  'board-uses:', 'use-case-sessions:', 'governance:',
];
export const isSharedView = (key: string): boolean => SHARED_VIEWS.some(prefix => key.startsWith(prefix));

interface Entry<T> {
  value: T;
  computedAt: number;
  /** The newest clear when this was started: a later clear of its key makes it wrong. */
  seq: number;
  /** Built by another copy of the Hub. */
  taken?: boolean;
}

interface Builder {
  build: () => Promise<unknown>;
  keep: (value: unknown) => boolean;
  lastAsked: number;
}

export interface WarmView { key: string; build: () => Promise<unknown>; keep?: (value: unknown) => boolean }

interface Store {
  entries: Map<string, Entry<unknown>>;
  inFlight: Map<string, { seq: number; run: Promise<Entry<unknown>> }>;
  /** How to rebuild each view people have asked for, so the scheduler can refresh it. */
  builders: Map<string, Builder>;
  /** Views kept ready from start-up, whether or not anyone has asked: re-read on every refresh run. */
  warmLists: Array<() => Promise<WarmView[]>>;
  /** Where figures are shared between copies of the Hub; null when they are not (tests). */
  shared: SharedStore | null;
  /** The clears last read, for when they cannot be read. */
  clears: Clears;
}

// One store per process, on globalThis: Next.js can load this file once for the route handlers and
// again for the scheduler started from instrumentation, and both must use the same kept figures.
const holder = globalThis as unknown as { __keptFigures?: Store };
// The database is loaded on first use, so importing this file never opens it.
const postgres: SharedStore = {
  clears: async () => (await import('@/lib/shared-figures')).sharedFigures.clears(),
  read: async (key, now, after) => (await import('@/lib/shared-figures')).sharedFigures.read(key, now, after),
  save: async (key, entry) => (await import('@/lib/shared-figures')).sharedFigures.save(key, entry),
  clear: async prefix => (await import('@/lib/shared-figures')).sharedFigures.clear(prefix),
  prune: async now => (await import('@/lib/shared-figures')).sharedFigures.prune(now),
};
const store: Store = (holder.__keptFigures ??= {
  entries: new Map(), inFlight: new Map(), builders: new Map(), warmLists: [], shared: postgres, clears: { latest: 0, byPrefix: [] },
});
const { entries, inFlight, builders, warmLists } = store;

/** Test hook: share figures through Postgres, or keep them in this process only. */
export function shareFigures(on: boolean): void {
  store.shared = on ? postgres : null;
}

/** Test hook. */
export function clearKeptFigures(): void {
  entries.clear();
  inFlight.clear();
  builders.clear();
  warmLists.length = 0;
  store.clears = { latest: 0, byPrefix: [] };
}

/** Drops what this process holds for keys starting with `prefix`, builds still running included. */
export function dropKept(prefix: string): void {
  for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
  for (const key of [...inFlight.keys()]) if (key.startsWith(prefix)) inFlight.delete(key);
}

/**
 * Drops every kept result whose key starts with `prefix`, on every copy of the Hub, for a change
 * that makes them wrong (closing a month, editing cost centres). The next request builds afresh,
 * and a build already running, which may have read the old data, is not kept. Erasing a person and
 * wiping the Audit Log clear the shared figures in their own transaction (clearSharedFigures).
 */
export async function forgetKeptFigures(prefix: string): Promise<void> {
  dropKept(prefix);
  try {
    await store.shared?.clear(prefix);
  } catch (err) {
    // What made them wrong is already done: other copies catch up at their next refresh.
    console.error('[kept-figures] could not clear shared figures', err);
  }
}

/** The clears so far. Read for every request, so a clear on another copy counts at once. */
async function currentClears(): Promise<Clears> {
  if (store.shared) {
    try {
      store.clears = await store.shared.clears();
    } catch (err) {
      console.error('[kept-figures] could not check for cleared figures', err);
    }
  }
  return store.clears;
}

/** The newest clear that covers `key`, for something built from it that is kept elsewhere. */
export async function newestClear(key: string): Promise<number> {
  return Math.max(0, ...(await currentClears()).byPrefix.filter(([prefix]) => key.startsWith(prefix)).map(([, seq]) => seq));
}

const wasCleared = (key: string, seq: number, clears: Clears) => clears.byPrefix.some(([prefix, at]) => at > seq && key.startsWith(prefix));

function put(key: string, entry: Entry<unknown>): void {
  entries.delete(key); // re-insert so Map order is least-recently-built first
  entries.set(key, entry);
  while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string);
}

/** What another copy of the Hub built, when it is newer than what this one holds. */
async function take(key: string, clears: Clears, now: () => number): Promise<Entry<unknown> | undefined> {
  if (!store.shared || !isSharedView(key)) return undefined;
  const after = entries.get(key)?.computedAt ?? 0;
  let found: SharedEntry | null = null;
  try {
    found = await store.shared.read(key, now(), after);
  } catch (err) {
    console.error('[kept-figures] could not read shared figures for key %s', key, err);
  }
  if (!found || wasCleared(key, found.seq, clears)) return undefined;
  const mine = entries.get(key);
  if (mine && mine.computedAt >= found.computedAt) return undefined;
  const entry: Entry<unknown> = { ...found, taken: true };
  put(key, entry);
  return entry;
}

function build<T>(key: string, fn: () => Promise<T>, keep: (v: T) => boolean, clears: Clears, now: () => number): Promise<Entry<T>> {
  const running = inFlight.get(key);
  // A build started before the figures were cleared may have read the old data: not joined.
  if (running && !wasCleared(key, running.seq, clears)) return running.run as Promise<Entry<T>>;
  const seq = clears.latest;
  const run: Promise<Entry<T>> = fn()
    .then(async value => {
      const entry: Entry<T> = { value, computedAt: now(), seq };
      if (inFlight.get(key)?.run === run && keep(value)) {
        put(key, entry);
        if (store.shared && isSharedView(key)) {
          // Saved after the page has its answer: a slow or failed save never holds anyone up.
          // Written out here, before the page has it: what a caller then does to it is never saved.
          const failed = (err: unknown) => console.error('[kept-figures] could not save shared figures for key %s', key, err);
          try {
            void store.shared.save(key, { bytes: serialize(value), computedAt: entry.computedAt, seq }).catch(failed);
          } catch (err) { failed(err); }
        }
      }
      return entry;
    })
    .finally(() => { if (inFlight.get(key)?.run === run) inFlight.delete(key); });
  inFlight.set(key, { seq, run: run as Promise<Entry<unknown>> });
  return run;
}

/** Brings an out-of-date result up to date in the background: another copy's newer one, else its own build. */
async function renew<T>(key: string, fn: () => Promise<T>, keep: (v: T) => boolean, clears: Clears, freshMs: number, now: () => number): Promise<void> {
  const found = (await take(key, clears, now)) ?? entries.get(key);
  // Built meanwhile by another request; or another copy is keeping this one up to date, and has a
  // little longer to finish its next build.
  if (found && now() - found.computedAt < freshMs + (found.taken ? TAKEN_GRACE_MS : 0)) return;
  await build(key, fn, keep, clears, now);
}

function remember(key: string, fn: () => Promise<unknown>, keep: (v: unknown) => boolean, at: number): void {
  builders.delete(key); // re-insert so Map order is least-recently-asked first
  builders.set(key, { build: fn, keep, lastAsked: at });
  while (builders.size > MAX_ENTRIES) builders.delete(builders.keys().next().value as string);
}

/**
 * The kept value for `key`, building it when absent. A stale value is returned at once and
 * rebuilt in the background; a background failure keeps the last good value. A build that
 * throws is never kept, and neither is one `keep` turns down. `force` builds afresh, for a page
 * reloading right after the person changed something it shows.
 */
export async function keptFigures<T>(
  key: string,
  fn: () => Promise<T>,
  opts: { keep?: (value: T) => boolean; force?: boolean; freshMs?: number; now?: () => number } = {},
): Promise<T> {
  remember(key, fn, (opts.keep ?? (() => true)) as (v: unknown) => boolean, (opts.now ?? Date.now)());
  return (await keptEntry(key, fn, opts)).value;
}

/** keptFigures with when the figures were worked out, and without asking the scheduler to keep them refreshed. */
export async function keptEntry<T>(
  key: string,
  fn: () => Promise<T>,
  opts: { keep?: (value: T) => boolean; force?: boolean; freshMs?: number; now?: () => number } = {},
): Promise<{ value: T; computedAt: number; stale: boolean }> {
  const now = opts.now ?? Date.now;
  const keep = opts.keep ?? (() => true);
  const freshMs = opts.freshMs ?? KEPT_FRESH_MS;
  const clears = await currentClears();
  let hit = entries.get(key) as Entry<T> | undefined;
  if (hit && wasCleared(key, hit.seq, clears)) { entries.delete(key); hit = undefined; }
  if (!opts.force) {
    // Or built by another request while this one was asking.
    hit ??= ((await take(key, clears, now)) ?? entries.get(key)) as Entry<T> | undefined;
    if (hit) {
      const stale = now() - hit.computedAt >= freshMs;
      if (stale) {
        // The key carries request values, so it is logged as data, never as the format string.
        renew(key, fn, keep, clears, freshMs, now).catch(err => console.error('[kept-figures] background rebuild failed for key %s', key, err));
      }
      return { value: hit.value, computedAt: hit.computedAt, stale };
    }
  }
  const entry = await build(key, fn, keep, clears, now);
  return { value: entry.value, computedAt: entry.computedAt, stale: false };
}

/**
 * Registers views to keep ready from start-up, before anyone asks: the organisation-wide pages
 * that every viewer allowed in sees the same way. The list is re-read on every refresh run, so it
 * follows the current month and which products are connected.
 */
export function keepWarm(list: () => Promise<WarmView[]>): void {
  warmLists.push(list);
}

export interface RefreshResult { refreshed: number; failed: number; left: number; dropped: number }

/**
 * Rebuilds kept figures: every registered start-up view, and every view asked for within
 * ASKED_WITHIN_MS, oldest first, one at a time so the database is never flooded. Views nobody
 * has asked for in that time are dropped. Stops at the run's time budget; the rest wait for the
 * next run (and are still served, a little older, meanwhile). A failed build keeps the last good
 * result.
 */
export async function refreshKeptFigures(opts: { now?: () => number; budgetMs?: number } = {}): Promise<RefreshResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const budget = opts.budgetMs ?? REFRESH_BUDGET_MS;

  let dropped = 0;
  for (const [key, b] of [...builders]) {
    if (started - b.lastAsked > ASKED_WITHIN_MS) {
      builders.delete(key);
      entries.delete(key);
      dropped++;
    }
  }

  const todo = new Map<string, { build: () => Promise<unknown>; keep: (v: unknown) => boolean }>();
  for (const list of warmLists) {
    try {
      for (const w of await list()) todo.set(w.key, { build: w.build, keep: w.keep ?? (() => true) });
    } catch (err) {
      console.error('[kept-figures] could not list the start-up views', err);
    }
  }
  for (const [key, b] of builders) if (!todo.has(key)) todo.set(key, { build: b.build, keep: b.keep });

  // What this copy lacks after a restart, or another copy has built since, is taken rather than rebuilt.
  const clears = await currentClears();
  for (const key of todo.keys()) {
    const mine = entries.get(key);
    if (mine && wasCleared(key, mine.seq, clears)) entries.delete(key);
    if (!entries.has(key) || started - entries.get(key)!.computedAt >= REFRESH_EVERY_MS - 30_000) await take(key, clears, now);
  }

  // Missing first, then oldest; a view rebuilt within the last refresh interval is left alone.
  const age = (key: string) => {
    const e = entries.get(key);
    return e ? started - e.computedAt : Number.MAX_SAFE_INTEGER;
  };
  const due = [...todo.keys()]
    .filter(key => age(key) >= REFRESH_EVERY_MS - 30_000)
    .sort((a, b) => age(b) - age(a));

  let refreshed = 0;
  let failed = 0;
  let i = 0;
  for (; i < due.length; i++) {
    if (now() - started >= budget) break;
    const key = due[i];
    const t = todo.get(key)!;
    try {
      await build(key, t.build, t.keep, await currentClears(), now);
      refreshed++;
    } catch (err) {
      failed++;
      console.error('[kept-figures] refresh failed for key %s', key, err);
    }
  }
  try {
    await store.shared?.prune(now());
  } catch (err) {
    console.error('[kept-figures] could not remove old shared figures', err);
  }
  return { refreshed, failed, left: due.length - i, dropped };
}
