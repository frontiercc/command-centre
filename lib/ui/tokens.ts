// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// How token counts read, the same for Claude, ChatGPT and Codex: new input plus output is the
// count, and cached input (stored or read back) is a count of its own beside it.

/** 1234567 -> "1.2M". */
export function compactTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

/** "18.4K tokens · 900.0K cached", without the cached part when there is none. */
export function tokensText(tokens: number, cached: number, format: (n: number) => string = compactTokens): string {
  return `${format(tokens)} tokens${cached > 0 ? ` · ${format(cached)} cached` : ''}`;
}

/** The two counts of a FinOps token breakdown. */
export function splitTokens(t: { input: number; output: number; cacheWrite: number; cacheRead: number }): { tokens: number; cached: number } {
  return { tokens: t.input + t.output, cached: t.cacheWrite + t.cacheRead };
}
