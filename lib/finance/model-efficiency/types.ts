// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The shapes of a model efficiency report: surfaces, activities, models and flags.

import type { LongPrompts } from '@/lib/finance/spend-review-format';

/**
 * Claude Code and Claude Cowork, plus Codex (priced per turn, judged on Claude
 * Code's kinds of work) and ChatGPT (each hour's cost shared across that
 * hour's replies, judged on Cowork's kinds of work) when OpenAI is connected.
 */
export type Surface = 'code' | 'cowork' | 'chatgpt' | 'codex';

export interface ModelSpend {
  model: string;
  tier: number;
  spendUsd: number;
  /** New input and output. */
  tokens: number;
  /** Cached input, stored or read back: a count of its own. */
  cachedTokens: number;
}

export interface MeasuredBreakdownItem {
  dimension: string;
  key: string;
  spendUsd: number;
  /** Invocation count — populated INSTEAD of `spendUsd` (which stays 0) for
   * dimensions with no per-event dollar figure (Cowork's skill/connector
   * drill-down: neither `cowork_skill_invocations` nor
   * `cowork_mcp_invocations` carries a cost — Cowork prices at the
   * api_request level, not per tool call). The Code branch never sets this. */
  count?: number;
}

export interface OpportunityFlag {
  premiumModel: string;
  premiumShare: number;
  targetModel: string | null;
  estCeilingUsd: number | null;
  /** Only with an estimate towards Claude Haiku 5.5, whose long prompts cost five times as much. */
  longPrompts?: LongPrompts;
  shareBasedOnly?: true;
  suppressedReason?: 'high_friction' | 'low_volume';
}

export interface ActivityRow {
  key: string;
  label: string;
  judged: true;
  totalSpendUsd: number;
  tokens: number;
  byModel: ModelSpend[];
  measuredBreakdown: MeasuredBreakdownItem[];
  friction: number | null;
  flag?: OpportunityFlag;
}
