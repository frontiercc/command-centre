// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Pull requests Claude helped write (the GitHub overlay). Pure, so every rule
 * is unit-tested. A pull request counts as Claude-assisted when:
 * - its description or one of its commit messages carries Claude Code's own
 *   attribution ("Generated with [Claude Code]", a "Co-Authored-By: Claude"
 *   trailer, or the noreply@anthropic.com co-author address), read in memory
 *   and never stored; or
 * - one of its commits matches a commit the same person recorded through
 *   Claude Code at about the same time (lib/pulse/code/github-tool-match.ts).
 * Codex is counted from that time match, and from a "Co-authored-by: Codex"
 * trailer or its noreply@openai.com address, which third-party reports say
 * recent Codex CLI versions add (OpenAI's own docs do not describe it). People
 * can switch attribution off, so the share is a floor, not a full count.
 */

export type PrAssist = 'claude' | 'codex' | null;

const CLAUDE_MARKERS = [
  /generated with \[?claude code\]?/i,
  /^\s*co-authored-by:\s*claude\b/im,
  /noreply@anthropic\.com/i,
];

const CODEX_MARKERS = [
  /^\s*co-authored-by:\s*codex\b/im,
  /noreply@openai\.com/i,
];

/** Pure: whether a description or commit message carries Claude Code's attribution. */
export function marksClaude(text: string | null | undefined): boolean {
  if (!text) return false;
  return CLAUDE_MARKERS.some(re => re.test(text));
}

/** Pure: whether a description or commit message carries a Codex co-author trailer. */
export function marksCodex(text: string | null | undefined): boolean {
  if (!text) return false;
  return CODEX_MARKERS.some(re => re.test(text));
}

/** Pure: who helped with a pull request, from its description, its commit messages and its commits' tool match. */
export function prAssistance(input: { body: string | null; commitMessages: string[]; commitTools: Array<'claude' | 'codex' | null> }): PrAssist {
  if (marksClaude(input.body) || input.commitMessages.some(marksClaude) || input.commitTools.includes('claude')) return 'claude';
  if (marksCodex(input.body) || input.commitMessages.some(marksCodex) || input.commitTools.includes('codex')) return 'codex';
  return null;
}

export interface PrRow { created_at: number; closed_at: number; merged_at: number | null; assisted: string | null; department?: string | null }

export interface PrGroup {
  merged: number;
  closedUnmerged: number;
  /** Median hours from opening to merging; null with no merged pull requests. */
  medianHoursToMerge: number | null;
}
/** A team's merged pull requests, by who helped. Listed from MIN_TEAM_MERGED merged pull requests. */
export interface PrTeam { department: string; merged: number; claude: number; codex: number }
export const MIN_TEAM_MERGED = 3;

export interface PrAssistSummary {
  windowDays: number;
  claude: PrGroup;
  codex: PrGroup;
  rest: PrGroup;
  merged: number;
  /** Teams by the author's department, most merged first. */
  teams: PrTeam[];
}

/** Pure: hours to merge in the words the pages use. */
export function mergeTime(h: number | null): string {
  if (h === null) return '\u2014';
  if (h < 1) return 'under an hour';
  if (h < 1.5) return '1 hour';
  if (h < 48) return `${Math.round(h)} hours`;
  return `${Math.round(h / 24)} days`;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Pure: pull requests closed in the window, split by who helped. */
export function summarisePrs(rows: PrRow[], windowDays: number): PrAssistSummary {
  const group = (pick: (r: PrRow) => boolean): PrGroup => {
    const g = rows.filter(pick);
    const merged = g.filter(r => r.merged_at !== null);
    return {
      merged: merged.length,
      closedUnmerged: g.length - merged.length,
      medianHoursToMerge: median(merged.map(r => Math.max(0, (r.merged_at! - r.created_at) / 3600))),
    };
  };
  const claude = group(r => r.assisted === 'claude');
  const codex = group(r => r.assisted === 'codex');
  const rest = group(r => r.assisted !== 'claude' && r.assisted !== 'codex');
  const byTeam = new Map<string, PrTeam>();
  for (const r of rows) {
    if (r.merged_at === null || !r.department) continue;
    const t = byTeam.get(r.department) ?? { department: r.department, merged: 0, claude: 0, codex: 0 };
    t.merged++;
    if (r.assisted === 'claude') t.claude++;
    if (r.assisted === 'codex') t.codex++;
    byTeam.set(r.department, t);
  }
  const teams = [...byTeam.values()].filter(t => t.merged >= MIN_TEAM_MERGED).sort((a, b) => b.merged - a.merged || a.department.localeCompare(b.department));
  return { windowDays, claude, codex, rest, merged: claude.merged + codex.merged + rest.merged, teams };
}
