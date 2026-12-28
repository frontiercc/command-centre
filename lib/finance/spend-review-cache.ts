// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Kept Spend Review results: a month's index and each person's review. The same kept figures as every
// other page (lib/kept-figures.ts), under their own keys. A result is fresh for FRESH_MS (current
// month) or PAST_MONTH_FRESH_MS (a finished month, which barely changes); once older, the kept
// result is served at once and rebuilt in the background, so after the first load nobody waits. The
// indexes are shared between copies of the Hub; a person's review stays in memory.
import type { SpendReviewIndex } from '@/lib/finance/spend-review/index-types';
import { dropKept, keptEntry } from '@/lib/kept-figures';

export const FRESH_MS = 5 * 60 * 1000;
export const PAST_MONTH_FRESH_MS = 60 * 60 * 1000;

export const SPEND_REVIEW_KEYS = 'spend-review:';

/** Test hook: drops every Spend Review result this process holds. */
export function clearSpendReviewCache(): void {
  dropKept(SPEND_REVIEW_KEYS);
}

/** The kept value for `key`, building it when absent (or when `force`). */
export function cached<T>(
  key: string,
  freshMs: number,
  fn: () => Promise<T>,
  opts: { force?: boolean; keep?: (value: T) => boolean; now?: () => number } = {},
): Promise<{ value: T; computedAt: number; stale: boolean }> {
  return keptEntry(SPEND_REVIEW_KEYS + key, fn, { ...opts, freshMs });
}

/** An index built while last month could not be read is shown once, never kept or shared. */
export const keepIndex = (index: SpendReviewIndex): boolean => !index.summary.priorCouldNotBeRead;
