// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Targets an admin sets (Admin → System), and whether a team or the organisation is on track
 * against each. Client-safe and pure, so Team coaching and So What read the same rule.
 *
 * - Depth: the share of work beyond a quick question. Work Pulse uses the department depth floor
 *   (targetDeptRealWorkPct, 33 when blank); Developer Pulse its own (targetCodeDeepPct, none when blank).
 * - Hardly used: the share of people who have hardly used it, read as a ceiling (targetHardlyUsedPct).
 * - First time: the share of the AI's answers (Claude, ChatGPT, Codex) that worked first time (targetFirstTimePct), shown
 *   from MIN_FIRST_TIME_ANSWERS judged answers.
 * A target of 0 or blank is no target, and that figure is not listed.
 */

export type TargetSurface = 'code' | 'cowork';
export type TargetStatus = 'on_track' | 'behind' | 'not_measured';

export interface Targets { deepPct: number | null; hardlyUsedPct: number | null; firstTimePct: number | null }

export interface TargetRow {
  key: 'deep' | 'hardly_used' | 'first_time';
  label: string;
  /** The figure as a share 0-1, or null when not measured. */
  value: number | null;
  /** The target as a whole per cent. */
  targetPct: number;
  /** Ceiling (at most) or floor (at least). */
  kind: 'floor' | 'ceiling';
  status: TargetStatus;
  /** Each platform's own figure, where more than one has data (first-time answers only). */
  split?: Array<{ name: string; value: number | null }>;
}

export const MIN_FIRST_TIME_ANSWERS = 20;
/** The hardly-used figure in words, wherever it shows. */
export const USED_ONCE_LABEL = 'Used it only once, of the people who used it';

/** Pure: a saved percentage as a target: null for 0 (no target), `blankDefault` for blank, nonsense or out of range. */
export function parseTargetPct(raw: unknown, blankDefault: number | null = null): number | null {
  const s = raw === null || raw === undefined ? '' : String(raw).trim();
  if (s === '') return blankDefault;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0 || n > 100) return blankDefault;
  return Math.round(n) || null;
}

function status(value: number | null, targetPct: number, kind: 'floor' | 'ceiling'): TargetStatus {
  if (value === null) return 'not_measured';
  const v = Math.round(value * 100);
  return (kind === 'floor' ? v >= targetPct : v <= targetPct) ? 'on_track' : 'behind';
}

/** Pure: the rows for one team or the organisation, one per target that is set. */
export function buildTargetRows(input: {
  surface: TargetSurface;
  targets: Targets;
  deepShare: number | null;
  hardlyUsedShare: number | null;
  firstTime: { answers: number; firstTime: number } | null;
  /** The same counts per platform, shown under the figure when more than one has answers. */
  firstTimeByPlatform?: Array<{ name: string; answers: number; firstTime: number }>;
}): TargetRow[] {
  const rows: TargetRow[] = [];
  const t = input.targets;
  if (t.deepPct !== null) {
    rows.push({
      key: 'deep',
      label: input.surface === 'code' ? 'Sessions that were multi-step work' : 'Work that was meaningful',
      value: input.deepShare, targetPct: t.deepPct, kind: 'floor', status: status(input.deepShare, t.deepPct, 'floor'),
    });
  }
  if (t.hardlyUsedPct !== null) {
    rows.push({
      key: 'hardly_used', label: USED_ONCE_LABEL,
      value: input.hardlyUsedShare, targetPct: t.hardlyUsedPct, kind: 'ceiling', status: status(input.hardlyUsedShare, t.hardlyUsedPct, 'ceiling'),
    });
  }
  if (t.firstTimePct !== null) {
    const ft = input.firstTime && input.firstTime.answers >= MIN_FIRST_TIME_ANSWERS ? input.firstTime.firstTime / input.firstTime.answers : null;
    const platforms = (input.firstTimeByPlatform ?? []).filter(p => p.answers > 0);
    rows.push({
      key: 'first_time', label: 'Answers that worked first time',
      value: ft, targetPct: t.firstTimePct, kind: 'floor', status: status(ft, t.firstTimePct, 'floor'),
      ...(platforms.length > 1 && ft !== null ? { split: platforms.map(p => ({ name: p.name, value: p.answers >= MIN_FIRST_TIME_ANSWERS ? p.firstTime / p.answers : null })) } : {}),
    });
  }
  return rows;
}
