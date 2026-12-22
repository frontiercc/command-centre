// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The shape of the finished report.
import type { Surface, ModelSpend, ActivityRow } from '@/lib/finance/model-efficiency/types';
import { computeCacheEfficiency } from '@/lib/finance/model-efficiency/cost-drivers';

export interface ModelEfficiencyReport {
  surface: Surface;
  enabled: boolean;
  hasData: boolean;
  period: { start: number; end: number };
  totals: { spendUsd: number; tokens: number };
  activities: ActivityRow[];
  unpricedModels: string[];
  belowVolume: { key: string; label: string; totalSpendUsd: number }[];
  /** Distinct priced models across every activity's `byModel`, ranked
   * most-expensive-first via `rankModelsByPrice` — the global price ordering
   * the UI uses to assign each model ONE stable colour (same shade for a
   * given model on every row), instead of the old per-activity tier rank
   * (which coloured the same model differently row to row). Priced-only,
   * same as `byModel` — unpriced models never appear here. */
  modelOrder: string[];
  /** Measured cache-read efficiency for the selected surface's period,
   * computed by `computeCacheEfficiency` over the total `TokenUsage` summed
   * across every activity's already-aggregated `usageByModel` (the same
   * per-model usage the opportunity-flag ceiling math reads). `ratio` is
   * null (never 0) when there is no input-side token volume to divide by. */
  cacheEfficiency: ReturnType<typeof computeCacheEfficiency>;
  /** Every priced model in use this period, summed across all activities'
   * `byModel` entries (`spendUsd` + `tokens` added, `tier` kept from the
   * first fold), sorted `spendUsd` descending. Unpriced models are excluded
   * — never a fabricated $0 row. This is the surface-wide "spend by model"
   * driver view; `byModel` on each `ActivityRow` stays the per-activity cut. */
  spendByModel: ModelSpend[];
  /** The period's MEASURED total spend (`totals.spendUsd`, restricted to
   * priced models) split across the four token classes, plus a fifth
   * `unclassifiedUsd` bucket. Computed by `computeCostByType` via the
   * allocation-by-list-rate-weights algorithm — NOT a raw sum of
   * `priceTokens` class terms — so it reconciles to measured spend on BOTH
   * surfaces (Code, where measured spend equals the token-priced figure, and
   * Cowork, where it is the real `cost_usd`). `unclassifiedUsd` holds the
   * measured spend of any priced model whose token usage could not be
   * allocated (no usage row, e.g. Cowork's forward-only `token_usage`
   * persistence leaves pre-cutover months with no parsed usage; or a
   * zero-weight rate) — never dropped, so the five fields always sum to
   * `totals.spendUsd` for priced models on both surfaces. */
  costByType: { inputUsd: number; outputUsd: number; cacheWriteUsd: number; cacheReadUsd: number; unclassifiedUsd: number };
}
