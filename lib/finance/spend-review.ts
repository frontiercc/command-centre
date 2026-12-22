// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Spend Review — one person's AI spend for a calendar month, by kind of work,
 * with what it produced and a better route where colleagues show one.
 *
 * Three questions, in this order:
 *   1. What is the money going on?  Spend by kind of work (Code + Cowork).
 *   2. Is it producing anything?    Output rate (Cowork) / commits (Code), depth.
 *   3. Is there a better route?     Skills and connectors colleagues use for the
 *                                   same kind of work, and a cheaper model where
 *                                   colleagues mostly use one.
 *
 * Spend reuses the FinOps primitives exactly (Code: `code_assistant_meta`
 * tokens priced with `priceTokens`; Cowork: the stored `cost_usd` on
 * `cowork_api_request` rows), so a person's month total here equals their
 * chargeback figure. An unpriced Code model is named, never priced at $0.
 *
 * The kind of work is AI-judged (Cowork per-message classifier collapsed per
 * session by `buildSessionTaskTypeMap`; Code session classifier `work_type`).
 * The month aligns with Anthropic's monthly spend-limit period (UTC calendar
 * month), so the review can sit beside the person's limit.
 *
 * Colleague comparisons use the trailing PEER_WINDOW_DAYS ending at the
 * review's end (or now), never the person's own sessions, and only show when
 * at least MIN_PEER_USERS other people did the same kind of work, so no figure
 * can be traced to one colleague. Colleagues are never named.
 */
export type { ReviewRoute, SpendReview } from '@/lib/finance/spend-review/types';
export type {
  SpendReviewPerson, SpendReviewTopRoute, EfficiencyEntry, EfficiencyReach, SpendReviewIndex,
} from '@/lib/finance/spend-review/index-types';
export { peopleById, userIdsByEmail } from '@/lib/finance/spend-review/people';
export { median, newTally, tallySession } from '@/lib/finance/spend-review/tally';
export {
  MIN_ADVICE_SESSIONS, SAVE_MAX_OUTCOME_DROP, STEP_UP_MIN_OUTCOME_GAIN, MIN_SAVE_USD, REREAD_SHARE_MIN,
  REREAD_ABOVE_PEERS, savingWorthIt, modelVendor, deriveModelFit, contextAdvice,
} from '@/lib/finance/spend-review/model-advice';
export { modelKey } from '@/lib/finance/spend-review/session-spend';
export {
  scheduledTaskName, cheaperFamiliesFor, summariseScheduledTask,
} from '@/lib/finance/spend-review/scheduled-tasks';
export { type UserKindShare, peersExcluding, shareColleagues } from '@/lib/finance/spend-review/peers';
export { suggestionKey, pickTopRoute } from '@/lib/finance/spend-review/routes';
export { EFFICIENCY_MIN_SESSIONS, keepsDepth, efficiencyRatio } from '@/lib/finance/spend-review/efficiency';
export { pageColleagues } from '@/lib/finance/spend-review/page-colleagues';
export { buildSpendReview } from '@/lib/finance/spend-review/person-review';
export { priorPeriod, halfSpendCount, buildSpendReviewIndex } from '@/lib/finance/spend-review/review-index';
