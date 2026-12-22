// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Adding up sessions, spend and tokens by model.
import type { TokenUsage } from '@/lib/pulse/code/rates';

export function median(values: number[]): number | null {
  // Colleagues' spends arrive in order, thousands at a time: only put in order what is not.
  const inOrder = values.every((n, i) => Number.isFinite(n) && (i === 0 || values[i - 1] <= n));
  const v = inOrder ? values : values.filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function addUsage(map: Map<string, TokenUsage>, model: string, u: TokenUsage): void {
  const e = map.get(model);
  map.set(model, e
    ? { inputTokens: e.inputTokens + u.inputTokens, outputTokens: e.outputTokens + u.outputTokens, cacheCreationTokens: e.cacheCreationTokens + u.cacheCreationTokens, cacheReadTokens: e.cacheReadTokens + u.cacheReadTokens }
    : { ...u });
}

export function addNum(map: Map<string, number>, key: string, n: number): void {
  map.set(key, (map.get(key) ?? 0) + n);
}

/** Running figures for one model on one kind of work. */
export interface ModelTally {
  people: Set<string>;
  sessions: number;
  spends: number[];
  /** Cowork sessions whose output was measured / that produced a file. */
  measured: number;
  produced: number;
  /** Sessions with a tier / at Tier 3. */
  tiered: number;
  deep: number;
}

/** A tally as colleagues' figures read it: the people only counted. */
export type TallyLike = Omit<ModelTally, 'people'> & { people: { readonly size: number } };

export function newTally(): ModelTally {
  return { people: new Set(), sessions: 0, spends: [], measured: 0, produced: 0, tiered: 0, deep: 0 };
}

/** One session into a tally. `mainModel` is the model that carried most of its spend. */
export function tallySession(t: ModelTally, s: { userId: string; spend: number | null; produced: boolean | null; tier: number | null }): void {
  t.people.add(s.userId);
  t.sessions += 1;
  if (s.spend !== null) t.spends.push(s.spend);
  if (s.produced !== null) { t.measured += 1; if (s.produced) t.produced += 1; }
  if (s.tier !== null) { t.tiered += 1; if (s.tier >= 3) t.deep += 1; }
}

/** The model that carried most of a session's priced spend. */
export function mainModel(spendByModel: Map<string, number>): string | null {
  let best: string | null = null;
  let max = -1;
  for (const [m, v] of spendByModel) if (v > max) { max = v; best = m; }
  return best;
}
