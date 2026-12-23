// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The scheduler and the page load the Spend Review cache separately: what one builds, the other finds.
import { describe, it, expect, vi } from 'vitest';

const load = async () => { vi.resetModules(); return import('@/lib/finance/spend-review-cache'); };

describe('the Spend Review cache', () => {
  it('is one per process, however many times it is loaded', async () => {
    const scheduler = await load();
    const page = await load();
    expect(page.cached).not.toBe(scheduler.cached);
    await scheduler.cached('index:2026-01', 60_000, async () => 'built ahead');
    const build = vi.fn(async () => 'built again');
    expect((await page.cached('index:2026-01', 60_000, build)).value).toBe('built ahead');
    expect(build).not.toHaveBeenCalled();
    page.clearSpendReviewCache();
    expect((await scheduler.cached('index:2026-01', 60_000, build)).value).toBe('built again');
  });

  it('does not keep a build that was running when it was cleared', async () => {
    const { cached, clearSpendReviewCache } = await load();
    let finish: ((_: string) => void) | undefined;
    const running = cached('user:1', 60_000, () => new Promise<string>(r => { finish = r; }));
    await vi.waitFor(() => expect(finish).toBeDefined());
    clearSpendReviewCache();
    finish!('old');
    await running;
    expect((await cached('user:1', 60_000, async () => 'new')).value).toBe('new');
  });
});
