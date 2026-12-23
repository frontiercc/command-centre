// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Adding up sessions, spend and tokens by model.
import type { TokenUsage } from '@/lib/pulse/code/rates';

/** Costs in order with one person's taken out: how many are left, and their median, without copying the rest. */
export interface SpendsWithout {
  readonly length: number;
  median(): number | null;
}

/** `all` and `mine` in ascending order; every value of `mine` is one of `all`. */
export function spendsWithout(all: number[], mine: number[]): SpendsWithout {
  const length = all.length - mine.length;
  /** Where each of `mine` sits in `all`, in ascending order. */
  const taken = (): number[] => {
    const at: number[] = [];
    for (const v of mine) {
      // From just after the last one taken, so equal costs take out one place each.
      let lo = at.length ? at[at.length - 1] + 1 : 0;
      let hi = all.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (all[mid] < v) lo = mid + 1; else hi = mid;
      }
      at.push(lo);
    }
    return at;
  };
  return {
    length,
    median() {
      if (length === 0) return null;
      const gone = taken();
      /** The nth cost left, counting from 0: move past each one taken out before it. */
      const nth = (n: number) => {
        let i = n;
        for (const g of gone) { if (g > i) break; i += 1; }
        return all[i];
      };
      const mid = Math.floor(length / 2);
      return length % 2 ? nth(mid) : (nth(mid - 1) + nth(mid)) / 2;
    },
  };
}

/** Two sums in dollars, highest first. Added up in another order they can differ far below a cent: that is a tie. */
export function bySpend(a: number, b: number): number {
  return Math.abs(a - b) < 1e-9 ? 0 : b - a;
}

export function median(values: number[] | SpendsWithout): number | null {
  if (!Array.isArray(values)) return values.median();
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

/** A tally as colleagues' figures read it: the people only counted, the costs only for their median. */
export type TallyLike = Omit<ModelTally, 'people' | 'spends'> & { people: { readonly size: number }; spends: number[] | SpendsWithout };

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

/** The model that carried most of a session's priced spend; equal spend goes by name. */
export function mainModel(spendByModel: Map<string, number>): string | null {
  let best: string | null = null;
  let max = -1;
  for (const [m, v] of spendByModel) if (v > max || (v === max && best !== null && m < best)) { max = v; best = m; }
  return best;
}
