// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What /api/finance/chargeback returns for the FinOps page.
import type { SurfaceSummary } from '@/components/finance/SurfaceTiles';
import type { LeaderboardEntry } from '@/components/finance/Leaderboard';
import type { InsightFacts } from '@/components/finance/InsightCard';
import type { SpendReviewSurface } from '@/lib/finance/spend-review-format';
import type { OfficeSpendData } from '@/components/finance/OfficeSpendPanel';
import type { AnthropicCostData } from '@/components/finance/AnthropicCostPanel';

export interface CodeTokens {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface ChargebackUser {
  userId: string;
  displayName: string;
  codeUsd: number;
  coworkUsd: number;
  /** ChatGPT and Codex, present when OpenAI's Compliance API is connected. */
  chatgptUsd?: number;
  codexUsd?: number;
  totalUsd: number;
  tokens?: CodeTokens;
  /** Used something this month and none of it had a price: the zeros are not spend. */
  unpricedOnly?: true;
}

export interface ChargebackCentre {
  name: string;
  code?: string | null;
  totalUsd: number;
  codeUsd: number;
  coworkUsd: number;
  /** ChatGPT and Codex, present when OpenAI's Compliance API is connected. */
  chatgptUsd?: number;
  codexUsd?: number;
  users: ChargebackUser[];
}

export interface ChargebackReport {
  /** Parts the route could not build (seats, office): their panels say so. */
  failed?: string[];
  /** Products that could not be read: every total is short of them (lib/finance/chargeback.ts). */
  missing?: SpendReviewSurface[];
  /** The months the picker offers, newest first (lib/finance/months.ts), and those Spend Review can open. */
  months?: string[];
  spendReviewMonths?: string[];
  period: string;
  periodStart: number;
  periodEnd: number;
  monthToDate: boolean;
  grandTotalUsd: number;
  estimated: boolean;
  status: 'open' | 'closed';
  closedAt: number | null;
  unpricedModels: string[];
  coworkCostCoverage: { withCost: number; total: number };
  codeTokens?: { input: number; output: number; cacheWrite: number; cacheRead: number };
  cacheSavingsUsd?: number | null;
  costCentres: ChargebackCentre[];
  unallocated: { totalUsd: number; users: ChargebackUser[] };
  /** By-surface spend + token summary (Chat/Code/Cowork). Absent on old closed snapshots. */
  surfaces?: SurfaceSummary;
  /** Top spenders across all cost centres + unallocated. Absent on old closed snapshots. */
  leaderboard?: LeaderboardEntry[];
  /** Server-computed month-end run-rate projection. null for historical periods; absent on old closed snapshots. */
  projection?: { projected: number; daysElapsed: number; daysInMonth: number } | null;
  /** Claude's and OpenAI's projected month-end spend, each from its own month-to-date spend. null without the vendor split. */
  projectionByVendor?: { claudeUsd: number; openaiUsd: number } | null;
  /** Server-computed deterministic facts + optional grounded narrative. Absent on old closed snapshots. */
  insight?: { facts: InsightFacts; narrative: string | null } | null;
  /** Wasted-seats estimate (licensed vs active-in-30d). null when licensedSeats is unset/invalid. Absent on old closed snapshots. */
  seats?: {
    licensed: number;
    activeUsers30d: number;
    unused: number;
    monthlyPriceUsd: number | null;
    estUnusedUsd: number | null;
  } | null;
  /** Claude / OpenAI split; present when OpenAI's Compliance API has sent data. */
  vendors?: { claudeUsd: number; openaiUsd: number };
  openaiUnpricedModels?: string[];
  /** The ChatGPT licence: seats x monthly price, charged apart from usage. null when no seat count is set. */
  chatgptSeats?: {
    licensed: number;
    activeUsers30d: number;
    unused: number;
    monthlyPriceUsd: number | null;
    monthlyLicenceUsd: number | null;
  } | null;
  /** Claude in Office, estimated from tokens; never in the totals. null without Office activity. */
  office?: OfficeSpendData | null;
  /** Anthropic's own figures for the month (Analytics or Admin API key); never in the totals. */
  anthropicCost?: AnthropicCostData | null;
  /** Claude Chat was used this month and no figure gives its spend. */
  chatNotIncluded?: boolean;
}
