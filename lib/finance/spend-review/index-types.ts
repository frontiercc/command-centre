// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The shapes of the index: each person's month, their leading suggestion and the efficiency boards.
import type { LongPrompts } from '@/lib/finance/spend-review-format';
import type { ReviewSurface } from '@/lib/finance/spend-review/types';

// ─── Index: everyone's month in one pass ─────────────────────────────────────

export interface SpendReviewPerson {
  userId: string;
  displayName: string;
  email: string | null;
  department: string | null;
  codeUsd: number;
  coworkUsd: number;
  /** ChatGPT and Codex, present when OpenAI's Compliance API is connected. */
  chatgptUsd?: number;
  codexUsd?: number;
  totalUsd: number;
  /** Last month's measured spend; null when there was none, 0 when they used AI with no price on it. */
  priorTotalUsd: number | null;
  /** Used something this month, but none of it had a price. */
  unpricedOnly: boolean;
  /** The kind of work carrying most of their spend. */
  mainWork: { label: string; surface: ReviewSurface; share: number } | null;
  /** Distinct better routes across their kinds of work (a tool suggested for two kinds counts once). */
  routeCount: number;
  /** Sessions started by a script or test harness this month (lib/pulse/code/automated-runs.ts). */
  automatedRuns: number;
  /**
   * The route the index leads with: the one with the largest estimated saving, else (none has a
   * saving) the one on the work carrying most of their spend. Null exactly when routeCount is 0.
   */
  topRoute: SpendReviewTopRoute | null;
  /** Working figures for the efficiency boards, one per vendor; removed before the index is returned. */
  _efficiency?: Record<EfficiencyVendor, EfficiencyFigures | null>;
}

/**
 * One better route, as the index lists it: what to change, the work it is for, and its
 * estimated saving. Built from the same routes the route count counts.
 */
export type SpendReviewTopRoute = (
  | { kind: 'tool'; toolType: 'skill' | 'connector'; name: string }
  | { kind: 'model'; direction: 'save' | 'step_up' | 'trial'; fromModel: string; toModel: string; /** toModel's price per token over fromModel's. */ priceRatio?: number; longPrompts?: LongPrompts }
  | { kind: 'context' }
  /** A scheduled task running on a costly model; cheaperFamilies as on the person's page (e.g. ["Sonnet", "Haiku"]). */
  | { kind: 'scheduled'; name: string; fromModel: string | null; cheaperFamilies: string[] }
) & {
  /** The kind of work the route is for; for a scheduled task, the task's name. */
  workLabel: string;
  surface: ReviewSurface;
  /** That work's (or task's) share of the person's spend this month. */
  workShare: number;
  /** Estimate: this month's sessions repriced at list price (a ceiling). Null when the route has no saving figure. */
  estSavingUsd: number | null;
};

/** The two efficiency boards: Claude's work (Code, Cowork) and OpenAI's (ChatGPT, Codex), never mixed. */
export type EfficiencyVendor = 'claude' | 'openai';
export interface EfficiencyFigures { vsColleagues: number | null; sessions: number; deepRate: number | null; peerDeepRate: number | null }

/** One row of "Most efficient this month". */
export interface EfficiencyEntry {
  userId: string;
  displayName: string;
  department: string | null;
  /** Median, across their comparable sessions, of each session's cost over colleagues' typical session for that kind of work (0.62 = 38% below). */
  vsColleagues: number;
  /** Comparable sessions behind it. */
  sessions: number;
  /** Share of those sessions at Tier 3, beside colleagues' for the same kinds of work. Null when not measured. */
  deepRate: number | null;
  peerDeepRate: number | null;
}

/** How far people got towards one vendor's board, so an empty board can say why. */
export interface EfficiencyReach {
  /** People with at least one comparable session on this vendor's work. */
  compared: number;
  /** The most comparable sessions any one person had. */
  mostSessions: number;
  /** People with at least `minSessions` comparable sessions... */
  enough: number;
  /** ...and of those, people whose sessions cost less than colleagues' (before the depth rule). */
  cheaper: number;
  /** EFFICIENCY_MIN_SESSIONS. */
  minSessions: number;
}

export interface SpendReviewIndex {
  period: string;
  /** The OpenAI Compliance API has sent ChatGPT or Codex spend (FinOps's Claude / OpenAI split exists). */
  openai: boolean;
  people: SpendReviewPerson[];
  /**
   * Most efficient this month on Claude's work (Code and Cowork only): lowest
   * cost against colleagues for the same work, with results beside it.
   */
  efficiency: EfficiencyEntry[];
  /** The same board on OpenAI's work (ChatGPT and Codex only). Empty while ChatGPT and Codex are hidden. */
  efficiencyOpenai: EfficiencyEntry[];
  /** Every connected product's models with no price, ChatGPT's and Codex's included. */
  unpricedModels: string[];
  summary: {
    totalUsd: number;
    /** The part of totalUsd that arrived with no person on it, so it is in nobody's row. Absent when there is none. */
    unmatchedUsd?: number;
    /** False when retention has started on last month: no change can be worked out, for anyone. */
    priorKept?: boolean;
    /** Last month could not be read this time: nobody's change is known, and nobody is new. Never kept (keepIndex). */
    priorCouldNotBeRead?: true;
    priorTotalUsd: number | null;
    /** Claude / OpenAI split of totalUsd: FinOps's own. Present only with that split (ChatGPT and Codex connected and shown). */
    vendors?: { claudeUsd: number; openaiUsd: number };
    /**
     * Last month's split, beside vendors. A month with no split (frozen
     * before ChatGPT and Codex, or with no OpenAI spend) counts as all Claude.
     * Null when last month had no spend.
     */
    priorVendors?: { claudeUsd: number; openaiUsd: number } | null;
    people: number;
    /** Fewest people whose spend makes up half the total; null below four people. */
    halfSpendPeople: number | null;
    topWork: { label: string; surface: ReviewSurface; share: number }[];
    peopleWithRoutes: number;
    /** Share of the month's list-price cost that is Claude re-reading earlier conversation, across everyone (Claude only). */
    orgRereadShare: number | null;
    /**
     * How far people got towards each efficiency board this month, so an empty
     * board can say why. OpenAI's is null while ChatGPT and Codex are hidden.
     * Absent from indexes cached before it existed.
     */
    efficiencyReach?: { claude: EfficiencyReach; openai: EfficiencyReach | null };
  };
}
