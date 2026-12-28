// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Average session times compared tool by tool. A session in one tool can be far shorter than in
 * another, so two plain averages can differ only because the tools were used in different
 * amounts. Here each tool is compared with itself and the results are added up.
 */

/** One tool's timed sessions, and their measured minutes added up. */
export interface ToolTime { sessions: number; minutes: number }
export type ByTool = Record<string, ToolTime>;

/** Both sides' average minutes a session, over the tools both have, each tool counting `weights` sessions. Null when they share none. */
export function likeForLike(a: ByTool, b: ByTool, weights: ByTool): { a: number; b: number; sessions: number; tools: string[] } | null {
  const tools = Object.keys(weights).filter(t => weights[t].sessions > 0 && (a[t]?.sessions ?? 0) > 0 && (b[t]?.sessions ?? 0) > 0).sort();
  const sessions = tools.reduce((s, t) => s + weights[t].sessions, 0);
  if (sessions === 0) return null;
  const average = (side: ByTool) => tools.reduce((s, t) => s + weights[t].sessions * (side[t].minutes / side[t].sessions), 0) / sessions;
  return { a: average(a), b: average(b), sessions, tools };
}

/** Only the tools `keep` accepts. */
export const pickTools = (times: ByTool, keep: (tool: string, time: ToolTime) => boolean): ByTool =>
  Object.fromEntries(Object.entries(times).filter(([tool, time]) => keep(tool, time)));

/** Every tool together: the plain average, or null with no sessions. */
export function overallAverage(times: ByTool): number | null {
  const all = Object.values(times);
  const sessions = all.reduce((s, t) => s + t.sessions, 0);
  return sessions > 0 ? all.reduce((s, t) => s + t.minutes, 0) / sessions : null;
}

/**
 * A decided card's time then and now. A decision that kept its tools' times is read tool by tool, at
 * the mix it was made on. One saved before those were kept holds only the average over every tool,
 * so it is read against the same average now. Null when no tool can be read both then and now.
 */
export function thenAndNow(then: { value: number; byTool?: ByTool }, nowByTool: ByTool, nowOverall: number | null): { then: number; now: number } | null {
  if (!then.byTool) return nowOverall === null ? null : { then: then.value, now: nowOverall };
  const pair = likeForLike(then.byTool, nowByTool, then.byTool);
  return pair && { then: pair.a, now: pair.b };
}

/** What the follow-up says when no tool can be read both then and now. */
export const NO_TOOL_BOTH_TIMES = 'No one tool was used enough for it both then and now to compare.';
