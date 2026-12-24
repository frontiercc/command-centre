// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Page figures shared through Postgres by two copies of the Hub (lib/shared-figures.ts): one builds,
// the other reads; a restart starts with the last ones; and a clear, an erasure above all, reaches
// what the other copy holds in memory. Each copy is its own load of lib/kept-figures.ts with its own memory.
//
// HARNESS RULE: modules reaching getClient() are dynamic-imported after
// createTestDbClient() has bound DATABASE_URL.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';

const MIN = 60_000;
type Kept = typeof import('@/lib/kept-figures');
let cleanup: () => Promise<void>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
let T = Date.now();
const now = () => T;

/** A copy of the Hub, just started: nothing in memory. */
async function copy(): Promise<Kept> {
  vi.resetModules();
  const g = globalThis as { __keptFigures?: unknown };
  const before = g.__keptFigures;
  g.__keptFigures = undefined;
  const kept = await import('@/lib/kept-figures');
  g.__keptFigures = before;
  return kept;
}
const saved = async () => (await (await import('@/lib/db/raw')).rawAll<{ key: string }>(db, (await import('drizzle-orm')).sql`SELECT key FROM shared_figures ORDER BY key`)).map(r => r.key);
const settled = (key: string) => vi.waitFor(async () => expect(await saved()).toContain(key));

beforeAll(async () => {
  const { createTestDbClient } = await import('./helpers/db');
  ({ client: db, cleanup } = await createTestDbClient('postgres'));
});
afterAll(async () => { await cleanup(); });
beforeEach(async () => {
  const { sql } = await import('drizzle-orm');
  await db.execute(sql`DELETE FROM shared_figures`);
  T = Date.now();
});

describe('page figures shared by two copies of the Hub', () => {
  it('one copy builds and the other reads it, Maps, Sets and dates included', async () => {
    const [a, b] = [await copy(), await copy()];
    const figures = { byTeam: new Map([['Sales', { people: new Set(['u1']), spend: 0.1 + 0.2 }]]), at: new Date(5), none: undefined, gap: null };
    await a.keptFigures('dashboard:all', async () => figures, { now });
    await settled('dashboard:all');
    const again = vi.fn(async () => figures);
    expect(await b.keptFigures('dashboard:all', again, { now })).toEqual(figures);
    expect(again).not.toHaveBeenCalled();
  });

  it('two requests for a page out of date at the same moment build it once', async () => {
    const a = await copy();
    await a.keptFigures('dashboard:once', async () => 0, { now });
    await settled('dashboard:once');
    T += 6 * MIN;
    let built = 0;
    const visit = () => a.keptFigures('dashboard:once', async () => ++built, { now });
    await Promise.all([visit(), visit(), visit()]);
    await vi.waitFor(async () => expect(await visit()).toBe(1));
    await new Promise(r => setTimeout(r, 100));
    expect(built).toBe(1);
  });

  it('never saves a page that differs by viewer', async () => {
    const a = await copy();
    for (const key of ['me:u1', 'cio:all', 'dept:Sales', 'spend-review:review:u1:2026-01']) await a.keptFigures(key, async () => 'private', { now });
    await a.keptFigures('stickiness:all', async () => 'shared', { now });
    await settled('stickiness:all');
    expect(await saved()).toEqual(['stickiness:all']);
  });

  it('a restart starts with the last figures, and rebuilds them behind the page when out of date', async () => {
    await (await copy()).keptFigures('dashboard:t3', async () => 'before the restart', { now });
    await settled('dashboard:t3');
    T += 10 * MIN;
    const restarted = await copy();
    expect(await restarted.keptFigures('dashboard:t3', async () => 'after', { now })).toBe('before the restart');
    // Built once, for whichever visit gets there first.
    await vi.waitFor(async () => expect(await restarted.keptFigures('dashboard:t3', async () => 'later', { now })).toMatch(/^(after|later)$/));
  });

  it('after a long stop, the page is built afresh', async () => {
    await (await copy()).keptFigures('dashboard:t4', async () => 'old', { now });
    await settled('dashboard:t4');
    T += 121 * MIN;
    expect(await (await copy()).keptFigures('dashboard:t4', async () => 'new', { now })).toBe('new');
  });

  it("the other copy follows the refreshing copy's builds instead of building its own", async () => {
    const [leader, other] = [await copy(), await copy()];
    let built = 0;
    leader.keepWarm(async () => [{ key: 'dashboard:t5', build: async () => `leader ${++built}` }]);
    const own = vi.fn(async () => 'own');
    for (let run = 1; run <= 3; run++) {
      await leader.refreshKeptFigures({ now });
      if (run === 1) await settled('dashboard:t5');
      await vi.waitFor(async () => {
        await other.keptFigures('dashboard:t5', own, { now });
        expect(await other.keptFigures('dashboard:t5', own, { now })).toBe(`leader ${run}`);
      });
      T += 5 * MIN;
    }
    expect(own).not.toHaveBeenCalled();
  });

  it("builds its own when the refreshing copy has stopped", async () => {
    const [leader, other] = [await copy(), await copy()];
    await leader.keptFigures('dashboard:t6', async () => 'leader', { now });
    await settled('dashboard:t6');
    expect(await other.keptFigures('dashboard:t6', async () => 'own', { now })).toBe('leader');
    T += 11 * MIN;
    await other.keptFigures('dashboard:t6', async () => 'own', { now });
    await vi.waitFor(async () => expect(await other.keptFigures('dashboard:t6', async () => 'later', { now })).toBe('own'));
  });

  it('a clear on one copy reaches the memory of the other, by prefix', async () => {
    const [a, b] = [await copy(), await copy()];
    for (const key of ['chargeback:2026-01', 'dashboard:t7', 'dept:Sales']) {
      await b.keptFigures(key, async () => 'before', { now });
    }
    await a.forgetKeptFigures('chargeback:');
    expect(await b.keptFigures('chargeback:2026-01', async () => 'after', { now })).toBe('after');
    expect(await b.keptFigures('dashboard:t7', async () => 'after', { now })).toBe('before');
    await a.forgetKeptFigures('');
    // Pages kept in memory only are cleared too.
    expect(await b.keptFigures('dept:Sales', async () => 'after', { now })).toBe('after');
  });

  it('a build running during a clear is neither saved nor served afterwards', async () => {
    const [a, b] = [await copy(), await copy()];
    let finish: ((_: string) => void) | undefined;
    const running = b.keptFigures('dashboard:t8', () => new Promise<string>(r => { finish = r; }), { now });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await a.forgetKeptFigures('');
    const after = b.keptFigures('dashboard:t8', async () => 'new', { now });
    expect(await after).toBe('new');
    finish!('old');
    await running;
    await settled('dashboard:t8');
    expect(await b.keptFigures('dashboard:t8', async () => 'x', { now })).toBe('new');
    expect(await (await copy()).keptFigures('dashboard:t8', async () => 'x', { now })).toBe('new');
  });

  it('erasing a person clears every copy, with the erasure', async () => {
    const { schema } = await import('@/lib/db/schema');
    const b = await copy();
    await db.insert(schema.users).values({ id: 'u-gone', email: 'gone@test.local', display_name: 'Gone Person' });
    await b.keptFigures('pulse-users::all', async () => ['Gone Person'], { now });
    await b.keptFigures('me:u-gone', async () => 'Gone Person', { now });
    await settled('pulse-users::all');
    const { deleteUserData } = await import('@/lib/db/queries');
    await deleteUserData('u-gone');
    expect(await saved()).toEqual([]);
    expect(await b.keptFigures('pulse-users::all', async () => [], { now })).toEqual([]);
    expect(await b.keptFigures('me:u-gone', async () => 'nobody', { now })).toBe('nobody');
  });

  it('saves what was built, not what the page then did to it', async () => {
    const a = await copy();
    const mine = await a.keptFigures<Record<string, string>>('dashboard:changed', async () => ({ team: 'Sales' }), { now });
    mine.viewer = 'only for me';
    await settled('dashboard:changed');
    expect(await (await copy()).keptFigures('dashboard:changed', async () => ({}), { now })).toEqual({ team: 'Sales' });
  });

  it("Spend Review's colleagues are read again after an erasure", async () => {
    vi.resetModules();
    const kept = await import('@/lib/kept-figures');
    kept.shareFigures(true);
    const { SPEND_REVIEW_KEYS } = await import('@/lib/finance/spend-review-cache');
    const { shareColleagues } = await import('@/lib/finance/spend-review/peers');
    const colleagues = shareColleagues(Infinity, () => kept.newestClear(SPEND_REVIEW_KEYS));
    const read = () => colleagues(db, {}, 0, 86_400, null);
    const first = await read();
    expect(await read()).toBe(first);
    await kept.forgetKeptFigures('chargeback:');
    expect(await read()).toBe(first);
    await kept.forgetKeptFigures('');
    expect(await read()).not.toBe(first);
  });

  it('works on its own when the shared figures cannot be read or written', async () => {
    const { sql } = await import('drizzle-orm');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await db.execute(sql`ALTER TABLE shared_figures RENAME TO shared_figures_off`);
    await db.execute(sql`ALTER TABLE figure_clears RENAME TO figure_clears_off`);
    try {
      const a = await copy();
      expect(await a.keptFigures('dashboard:t10', async () => 'built', { now })).toBe('built');
      expect(await a.keptFigures('dashboard:t10', async () => 'again', { now })).toBe('built');
      await vi.waitFor(() => expect(quiet.mock.calls.some(c => String(c[0]).includes('could not save'))).toBe(true));
      await expect(a.forgetKeptFigures('chargeback:')).resolves.toBeUndefined();
    } finally {
      await db.execute(sql`ALTER TABLE shared_figures_off RENAME TO shared_figures`);
      await db.execute(sql`ALTER TABLE figure_clears_off RENAME TO figure_clears`);
      quiet.mockRestore();
    }
  });
});
