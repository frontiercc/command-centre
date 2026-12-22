// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Cost by type of token and the share of input served from cache.
import { normalizeModelId, type ModelRates, type TokenUsage } from '@/lib/pulse/code/rates';
import type { ModelSpend } from '@/lib/finance/model-efficiency/types';

/**
 * Pure measured cache-efficiency helper: the share of input-side tokens that
 * were served from cache. Output tokens are deliberately EXCLUDED from the
 * denominator — cache reads only ever substitute for input-side tokens
 * (prompt/context), never for generation. `ratio` is `null` (never 0) when
 * there is no input-side token volume at all, so a genuinely-idle activity
 * reads as "no data" rather than a fabricated 0% efficiency.
 */
export function computeCacheEfficiency(u: TokenUsage): { ratio: number | null; cacheReadTokens: number; inputSideTokens: number } {
  const inputSideTokens = u.inputTokens + u.cacheCreationTokens + u.cacheReadTokens;
  const ratio = inputSideTokens > 0 ? u.cacheReadTokens / inputSideTokens : null;
  return { ratio, cacheReadTokens: u.cacheReadTokens, inputSideTokens };
}

/**
 * Split MEASURED per-model spend (`byModel[].spendUsd`) across the four
 * token classes by allocating each model's spend using that model's
 * LIST-RATE class weights (raw `priceTokens` class terms), never by summing
 * raw `priceTokens` terms directly as the class dollars.
 *
 * This is deliberate, not cosmetic: Code's `byModel.spendUsd` already equals
 * `Σ priceTokens` class terms (so allocation reproduces them exactly), but
 * Cowork's is the independently-measured `cost_usd` (which never equals the
 * list-rate `priceTokens` figure) — a raw-sum approach would silently fail
 * to reconcile to `totals.spendUsd` for Cowork. Allocating measured spend by
 * list-rate WEIGHTS (a ratio, not an absolute figure) reconciles for both:
 * `Σ costByType === Σ byModel.spendUsd` always, by construction.
 *
 * A model with no rate entry contributes nothing anywhere (a genuinely
 * unpriced model — real `byModel` inputs never contain one, since
 * `rankModelsByPrice` already filters those out; the guard exists so this
 * exported pure function stays defensive against a hand-built input).
 *
 * A PRICED model (has a rate, so its spend is real and counted in
 * `byModel`/`totals.spendUsd`) that has no usable per-model usage — no
 * `usageByModel` entry at all, or usage whose list-rate weight sums to zero
 * across all four classes (`denom <= 0`) — cannot be allocated to a token
 * class, but its spend must not be silently dropped (this is the gap fixed
 * here: Cowork's `token_usage` persistence is forward-only, so any
 * pre-cutover period has real `cost_usd` with no parsed usage at all). That
 * spend lands in `unclassifiedUsd` instead, so the reconciliation invariant
 * holds unconditionally: `inputUsd + outputUsd + cacheWriteUsd + cacheReadUsd
 * + unclassifiedUsd === Σ(priced byModel.spendUsd)` for every input, not just
 * ones where every priced model happens to have usable usage.
 */
export function computeCostByType(
  byModel: ModelSpend[],
  usageByModel: Map<string, TokenUsage>,
  rates: ModelRates,
): { inputUsd: number; outputUsd: number; cacheWriteUsd: number; cacheReadUsd: number; unclassifiedUsd: number } {
  const costByType = { inputUsd: 0, outputUsd: 0, cacheWriteUsd: 0, cacheReadUsd: 0, unclassifiedUsd: 0 };
  const M = 1_000_000;

  for (const m of byModel) {
    const r = rates[m.model] ?? rates[normalizeModelId(m.model)];
    if (!r) continue; // genuinely unpriced — contributes nothing anywhere

    const usage = usageByModel.get(m.model);
    if (!usage) {
      // Priced, but no usage row to derive class weights from — measured
      // spend still counts, just not attributable to a class.
      costByType.unclassifiedUsd += m.spendUsd;
      continue;
    }

    const raw = {
      input: (usage.inputTokens / M) * r.in,
      output: (usage.outputTokens / M) * r.out,
      cacheWrite: (usage.cacheCreationTokens / M) * r.cacheWrite,
      cacheRead: (usage.cacheReadTokens / M) * r.cacheRead,
    };
    const denom = raw.input + raw.output + raw.cacheWrite + raw.cacheRead;
    if (denom <= 0) {
      // Priced, usage present, but zero list-rate weight (e.g. an all-zero
      // rate) — still can't derive a class split; goes to unclassified
      // rather than being dropped.
      costByType.unclassifiedUsd += m.spendUsd;
      continue;
    }

    costByType.inputUsd += m.spendUsd * (raw.input / denom);
    costByType.outputUsd += m.spendUsd * (raw.output / denom);
    costByType.cacheWriteUsd += m.spendUsd * (raw.cacheWrite / denom);
    costByType.cacheReadUsd += m.spendUsd * (raw.cacheRead / denom);
  }

  return costByType;
}
