// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Adding up spend and tokens for each activity and model.
import type { TokenUsage } from '@/lib/pulse/code/rates';
import type { ModelSpend, MeasuredBreakdownItem, ActivityRow } from '@/lib/finance/model-efficiency/types';

export const UNCLASSIFIED_KEY = 'unclassified';
/** Cap on how many measured-breakdown entries (skill/subagent/effort, or
 * skill/connector for Cowork) surface per activity — top-N by spend. */
export const MAX_MEASURED_BREAKDOWN = 5;

function labelFor(key: string): string {
  if (key === UNCLASSIFIED_KEY) return 'Unclassified';
  return key
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
}

export interface ActivityAcc {
  key: string;
  label: string;
  totalSpendUsd: number;
  tokens: number;
  sessionIds: Set<string>;
  usageByModel: Map<string, TokenUsage>;
  spendByModel: Map<string, number>;
  tokensByModel: Map<string, number>;
  breakdown: Map<string, MeasuredBreakdownItem>;
}

export function getOrCreateActivity(activities: Map<string, ActivityAcc>, key: string): ActivityAcc {
  let a = activities.get(key);
  if (!a) {
    a = {
      key,
      label: labelFor(key),
      totalSpendUsd: 0,
      tokens: 0,
      sessionIds: new Set(),
      usageByModel: new Map(),
      spendByModel: new Map(),
      tokensByModel: new Map(),
      breakdown: new Map(),
    };
    activities.set(key, a);
  }
  return a;
}

export function addBreakdown(activity: ActivityAcc, dimension: string, key: string, spendUsd: number): void {
  const mapKey = `${dimension}:${key}`;
  const existing = activity.breakdown.get(mapKey);
  if (existing) existing.spendUsd += spendUsd;
  else activity.breakdown.set(mapKey, { dimension, key, spendUsd });
}

/** Count-based sibling of `addBreakdown` — see `MeasuredBreakdownItem.count`.
 * `spendUsd` stays 0 (never a count masquerading as dollars). */
export function addBreakdownCount(activity: ActivityAcc, dimension: string, key: string, increment: number): void {
  const mapKey = `${dimension}:${key}`;
  const existing = activity.breakdown.get(mapKey);
  if (existing) existing.count = (existing.count ?? 0) + increment;
  else activity.breakdown.set(mapKey, { dimension, key, spendUsd: 0, count: increment });
}

export function sumUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
  };
}

/** New input and output; cached input is counted apart (cachedTotal). */
export function tokenTotal(u: TokenUsage): number {
  return u.inputTokens + u.outputTokens;
}

export function cachedTotal(u: TokenUsage): number {
  return u.cacheCreationTokens + u.cacheReadTokens;
}

export const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 };

/** Sum every activity's already-aggregated per-model `TokenUsage` into one
 * surface-wide total — the input to `computeCacheEfficiency`. Shared by both
 * the Code and Cowork builders (`ActivityAcc` is the common accumulator
 * shape). */
export function sumAllUsage(activities: Map<string, ActivityAcc>): TokenUsage {
  let total: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 };
  for (const activity of activities.values()) {
    for (const usage of activity.usageByModel.values()) {
      total = sumUsage(total, usage);
    }
  }
  return total;
}

/** Fold every activity's already-aggregated per-model `TokenUsage` into one
 * surface-wide map, keyed by model — the per-model sibling of `sumAllUsage`.
 * Feeds `computeCostByType` (which needs one total `TokenUsage` per model,
 * not per activity, to derive each model's class weights). */
export function foldUsageByModel(activities: Map<string, ActivityAcc>): Map<string, TokenUsage> {
  const total = new Map<string, TokenUsage>();
  for (const activity of activities.values()) {
    for (const [model, usage] of activity.usageByModel) {
      const existing = total.get(model);
      total.set(model, existing ? sumUsage(existing, usage) : usage);
    }
  }
  return total;
}

/** Fold every `ActivityRow.byModel` entry into one surface-wide
 * `Map<model, ModelSpend>` (summing `spendUsd` and the tokens; `tier` is kept
 * from whichever activity is folded first — the field is cosmetic here,
 * ordering below is by `spendUsd` not `tier`), then sort `spendUsd`
 * descending. `byModel` is already priced-only (unpriced models never enter
 * it — see the Code/Cowork loops above), so `spendByModel` inherits that
 * exclusion for free; never a fabricated $0 row. */
export function foldSpendByModel(activityRows: ActivityRow[]): ModelSpend[] {
  const map = new Map<string, ModelSpend>();
  for (const activity of activityRows) {
    for (const m of activity.byModel) {
      const existing = map.get(m.model);
      if (existing) {
        existing.spendUsd += m.spendUsd;
        existing.tokens += m.tokens;
        existing.cachedTokens += m.cachedTokens;
      } else {
        map.set(m.model, { model: m.model, tier: m.tier, spendUsd: m.spendUsd, tokens: m.tokens, cachedTokens: m.cachedTokens });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.spendUsd - a.spendUsd);
}
