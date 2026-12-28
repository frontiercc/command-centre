// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * How long by hand, beside the time with `tool`, in words. A small difference is given to one decimal,
 * never rounded to "1 times"; a shorter time is said to be shorter, never "0.6 times as long".
 */
export function timesAsLong(ratio: number, tool = 'AI'): string {
  if (ratio < 0.95) return `less time than with ${tool}`;
  if (ratio < 1.05) return 'about as long';
  if (ratio < 1.75) return `about ${ratio.toFixed(1)} times as long`;
  if (ratio < 2.5) return 'about twice as long';
  if (ratio < 3.5) return 'about three times as long';
  return `about ${Math.round(ratio)} times as long`;
}
