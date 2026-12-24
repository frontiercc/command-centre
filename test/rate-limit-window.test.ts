// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('isRateLimited over a long window', () => {
  afterEach(() => vi.useRealTimers());

  it('still counts requests after the clean-up has run, until their own window has passed', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { isRateLimited } = await import('@/lib/auth/rate-limit');
    const window = 15 * 60_000;
    for (let i = 0; i < 5; i++) expect(isRateLimited('reset:ip', 5, window)).toBe(false);
    vi.advanceTimersByTime(11 * 60_000); // two clean-ups
    expect(isRateLimited('reset:ip', 5, window)).toBe(true);
    vi.advanceTimersByTime(5 * 60_000);
    expect(isRateLimited('reset:ip', 5, window)).toBe(false);
  });
});
