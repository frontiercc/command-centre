// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The efficiency boards: each person's session costs against colleagues'.
import type { ReviewSurface } from '@/lib/finance/spend-review/types';
import type {
  SpendReviewPerson, EfficiencyVendor, EfficiencyFigures, EfficiencyEntry, EfficiencyReach,
} from '@/lib/finance/spend-review/index-types';
import { median } from '@/lib/finance/spend-review/tally';
import { MIN_OUTCOME_SESSIONS } from '@/lib/finance/spend-review/model-advice';

/** Which board a kind of work counts towards. */
export function efficiencyVendorOf(surface: ReviewSurface): EfficiencyVendor {
  return surface === 'chatgpt' || surface === 'codex' ? 'openai' : 'claude';
}

/**
 * One vendor's board from everyone's working figures: below colleagues, as
 * deep as them, at least EFFICIENCY_MIN_SESSIONS comparable sessions (already
 * applied), cheapest first, top EFFICIENCY_TOP.
 */
export function rankEfficiency(people: SpendReviewPerson[], vendor: EfficiencyVendor): EfficiencyEntry[] {
  return people
    .map(p => ({ p, e: p._efficiency?.[vendor] ?? null }))
    .filter((x): x is { p: SpendReviewPerson; e: EfficiencyFigures & { vsColleagues: number } } =>
      x.e != null && x.e.vsColleagues != null && x.e.vsColleagues < 1 && keepsDepth(x.e.deepRate, x.e.peerDeepRate))
    .map(({ p, e }) => ({ userId: p.userId, displayName: p.displayName, department: p.department, vsColleagues: e.vsColleagues, sessions: e.sessions, deepRate: e.deepRate, peerDeepRate: e.peerDeepRate }))
    .sort((a, b) => a.vsColleagues - b.vsColleagues)
    .slice(0, EFFICIENCY_TOP);
}

/** People need this many sessions in kinds of work with colleagues to compare against. */
export const EFFICIENCY_MIN_SESSIONS = 10;
/**
 * Only people whose work stayed as deep as colleagues' rank: a Tier 3 share no
 * more than this far below theirs. In Sept 2026 four of the five
 * cheapest had 0% Tier 3 against colleagues' 20-25%: cheaper because shallower.
 */
export const EFFICIENCY_MAX_DEPTH_GAP = 0.1;

export function keepsDepth(deepRate: number | null, peerDeepRate: number | null): boolean {
  if (deepRate === null || peerDeepRate === null) return false;
  return deepRate >= peerDeepRate - EFFICIENCY_MAX_DEPTH_GAP;
}
export const EFFICIENCY_TOP = 10;

interface Comparison {
  /** Per kind of work with colleagues to compare against: the person's priced session spends, and colleagues' median session spend. */
  kinds: Array<{ spends: number[]; peerMedian: number | null }>;
  sessions: number;
  tiered: number;
  deep: number;
  peerTiered: number;
  peerDeep: number;
}
export function newComparison(): Comparison {
  return { kinds: [], sessions: 0, tiered: 0, deep: 0, peerTiered: 0, peerDeep: 0 };
}

/** A person's figures for one vendor's board; null below EFFICIENCY_MIN_SESSIONS comparable sessions. */
export function efficiencyFigures(c: Comparison): EfficiencyFigures | null {
  if (c.sessions < EFFICIENCY_MIN_SESSIONS) return null;
  return {
    vsColleagues: efficiencyRatio(c.kinds),
    sessions: c.sessions,
    deepRate: c.tiered >= MIN_OUTCOME_SESSIONS ? c.deep / c.tiered : null,
    peerDeepRate: c.peerTiered >= MIN_OUTCOME_SESSIONS ? c.peerDeep / c.peerTiered : null,
  };
}

/**
 * How a person's session cost compares with colleagues', session by session.
 *
 * Every comparable session (a priced session of a classified kind of work that
 * enough colleagues also do: MIN_PEER_USERS people and MIN_PEER_SESSIONS
 * sessions) gives one ratio: that session's spend over colleagues' median
 * session spend for the same kind of work. The score is the median of those
 * ratios, across all the person's kinds of work on one vendor:
 *
 *   vsColleagues = median over sessions s of ( spend(s) / peerMedian(kind of s) )
 *
 * Comparing like with like: a person doing bigger kinds of work is compared
 * with colleagues doing those kinds, not with everyone. Pooling sessions keeps
 * people whose work is spread over many kinds, each with only a session or
 * two, and the median keeps one unusually dear or cheap session from moving
 * the score. Kinds whose colleagues' median is missing or zero are skipped.
 * Null with nothing comparable.
 */
export function efficiencyRatio(kinds: Array<{ spends: number[]; peerMedian: number | null }>): number | null {
  const ratios: number[] = [];
  for (const k of kinds) {
    if (k.peerMedian === null || k.peerMedian <= 0) continue;
    for (const spend of k.spends) ratios.push(spend / k.peerMedian);
  }
  return median(ratios);
}

export function newReach(): EfficiencyReach {
  return { compared: 0, mostSessions: 0, enough: 0, cheaper: 0, minSessions: EFFICIENCY_MIN_SESSIONS };
}

export function addReach(r: EfficiencyReach, c: Comparison, f: EfficiencyFigures | null): void {
  if (c.sessions === 0) return;
  r.compared += 1;
  r.mostSessions = Math.max(r.mostSessions, c.sessions);
  if (!f) return;
  r.enough += 1;
  if (f.vsColleagues !== null && f.vsColleagues < 1) r.cheaper += 1;
}
