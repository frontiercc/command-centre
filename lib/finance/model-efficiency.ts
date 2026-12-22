// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * FinOps — Model Efficiency engine.
 *
 * Visibility-first: an activity × model × cost cross-tab per surface, plus a
 * neutral, data-driven "worth reviewing" flag for activities where a high
 * share of spend ran on the top-priced model. CCC does not measure output
 * quality, so this NEVER prescribes a switch — only flags a candidate for
 * human review, always carrying an estimated-ceiling caveat.
 *
 * Reuses the exact Developer Pulse spend primitive (`priceTokens` /
 * `lib/pulse/code/rates.ts`) — no parallel cost math. Money is never
 * fabricated: an unpriced model contributes neither spend nor tokens to any
 * activity total and is surfaced in `unpricedModels` instead (never $0).
 *
 * `deriveFlag` is defined once (`model-efficiency/flag.ts`) and reused, unmodified, by both the Code
 * and Cowork branches.
 *
 * Cowork spend is MEASURED (the stored `cowork_messages.cost_usd`), never
 * re-derived from tokens — unlike Code, where spend IS the token-priced
 * figure. Tokens (parsed from `token_usage`) feed ONLY the opportunity
 * flag's estimated ceiling; a row with no parseable tokens still counts its
 * real cost_usd toward spend (see `parseCoworkTokenUsage`).
 */
import type { Surface } from '@/lib/finance/model-efficiency/types';
import type { ModelEfficiencyReport } from '@/lib/finance/model-efficiency/report';
import { buildCodeModelEfficiency } from '@/lib/finance/model-efficiency/code';
import { buildCoworkModelEfficiency } from '@/lib/finance/model-efficiency/cowork';

export type { Surface, ModelSpend, MeasuredBreakdownItem, OpportunityFlag, ActivityRow } from '@/lib/finance/model-efficiency/types';
export { computeCacheEfficiency, computeCostByType } from '@/lib/finance/model-efficiency/cost-drivers';
export type { ModelEfficiencyReport } from '@/lib/finance/model-efficiency/report';
export { PREMIUM_SHARE_MIN, FRICTION_MAX, MIN_SESSIONS, MIN_SPEND, deriveFlag } from '@/lib/finance/model-efficiency/flag';
export { tokenTotal, cachedTotal } from '@/lib/finance/model-efficiency/activity';
export {
  MECHANISM_TASK_TYPES, type SessionKindRow, sessionKindSql, buildSessionTaskTypeMap,
} from '@/lib/finance/model-efficiency/session-kind';
export { parseCoworkTokenUsage } from '@/lib/finance/model-efficiency/cowork';

/**
 * Build a Model Efficiency report for one surface + calendar-month period.
 * `nowS` is accepted for parity with the Cowork branch / future callers
 * (e.g. month-to-date framing) but the Code path doesn't need it today.
 */
export async function buildModelEfficiency(
  surface: Surface,
  period: string,
  nowS: number = Math.floor(Date.now() / 1000),
): Promise<ModelEfficiencyReport> {
  void nowS;
  if (surface === 'cowork' || surface === 'chatgpt') {
    return buildCoworkModelEfficiency(period, surface);
  }
  return buildCodeModelEfficiency(period, surface);
}
