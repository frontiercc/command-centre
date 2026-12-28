// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The "worth reviewing" flag and its thresholds.
import type { ModelRates, TokenUsage } from '@/lib/pulse/code/rates';
import { rankModelsByPrice, nextCheaperInUse, estimateCeilingUsd } from '@/lib/finance/model-tiering';
import { movePricing } from '@/lib/finance/spend-review/model-advice';
import type { OpportunityFlag } from '@/lib/finance/model-efficiency/types';

// ─── Tuning constants (not admin-editable in v1 — calibrate against real
// demo data before final) ──────────────────────────────────────────
export const PREMIUM_SHARE_MIN = 0.4;
export const FRICTION_MAX = 0.15;
export const MIN_SESSIONS = 5;
export const MIN_SPEND = 25;

/**
 * Shared opportunity-flag derivation — Code and Cowork (with
 * `checkFriction: false`) both call this. Neutral + data-driven: never
 * recommends, only flags a candidate for human review.
 *
 * `usageByModel` carries the activity's aggregated per-model token usage —
 * used ONLY for the estimate-ceiling math (`estimateCeilingUsd`/`priceTokens`),
 * which is necessarily per-token-class. `spendByModel` carries the activity's
 * MEASURED per-model spend (Code: this equals `priceTokens` since Code spend
 * IS the token-priced figure; Cowork: this is the real `SUM(cost_usd)` split)
 * and is what `premiumShare` is derived from, so the share's numerator and
 * denominator (`activity.totalSpendUsd`, itself measured) share the same cost
 * basis on both surfaces — never a list-repriced figure divided by a measured
 * total.
 */
export function deriveFlag(
  activity: { totalSpendUsd: number },
  ctx: { friction: number | null; sessionCount: number },
  modelsInUse: string[],
  usageByModel: Map<string, TokenUsage>,
  rates: ModelRates,
  opts: { checkFriction: boolean },
  spendByModel: Map<string, number>,
): OpportunityFlag | undefined {
  const ranked = rankModelsByPrice(modelsInUse, rates);
  if (ranked.length === 0) return undefined;

  const premiumModel = ranked[0];
  const premiumUsage = usageByModel.get(premiumModel);
  const totalSpend = activity.totalSpendUsd;
  const measuredPremiumSpend = spendByModel.get(premiumModel) ?? 0;
  const premiumShare = totalSpend > 0 ? Math.min(1, measuredPremiumSpend / totalSpend) : 0;

  // Minimum-volume guard — below floor, never flagged. Caller records this
  // activity in `belowVolume` instead.
  if (ctx.sessionCount < MIN_SESSIONS || totalSpend < MIN_SPEND) {
    return undefined;
  }

  if (premiumShare < PREMIUM_SHARE_MIN) {
    return undefined;
  }

  // High-friction activities are suppressed — a downgrade there likely
  // backfires. Flag object is present (so the UI can render it as
  // "suppressed") but carries no target/ceiling.
  if (opts.checkFriction && ctx.friction !== null && ctx.friction > FRICTION_MAX) {
    return {
      premiumModel,
      premiumShare,
      targetModel: null,
      estCeilingUsd: null,
      suppressedReason: 'high_friction',
    };
  }

  const targetModel = nextCheaperInUse(premiumModel, modelsInUse, rates);
  const move = movePricing(premiumModel, premiumUsage, rates);
  const estCeilingUsd = targetModel && premiumUsage
    ? estimateCeilingUsd(premiumUsage, premiumModel, targetModel, move.rates)
    : null;

  const flag: OpportunityFlag = { premiumModel, premiumShare, targetModel, estCeilingUsd };
  if (targetModel && estCeilingUsd !== null) Object.assign(flag, move.longPrompts(targetModel));
  if (opts.checkFriction === false) flag.shareBasedOnly = true;
  return flag;
}
