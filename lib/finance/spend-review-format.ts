// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Client-safe formatting shared by the Spend Review page and the report section.

/** How far a cost ratio sits from colleagues, e.g. "0.2%" or "58%": one decimal place under 10%,
 *  so a small gap is shown as it is rather than rounded to 0%. */
export function gapPct(ratio: number): string {
  const gap = Math.round(Math.abs(1 - ratio) * 1000) / 10; // one decimal place
  if (gap >= 10) return `${Math.round(gap)}%`;
  if (gap < 0.1) return 'under 0.1%';
  return `${gap.toFixed(1)}%`;
}

export type SpendReviewSurface = 'code' | 'cowork' | 'chatgpt' | 'codex';

/** A product's name on the Spend Review pages and report. With OpenAI connected, Claude's say Claude. */
export function surfaceName(surface: SpendReviewSurface, openai: boolean): string {
  if (surface === 'chatgpt') return 'ChatGPT';
  if (surface === 'codex') return 'Codex';
  if (surface === 'code') return openai ? 'Claude Code' : 'Code';
  return openai ? 'Claude Cowork' : 'Cowork';
}

/** "1 Oct": day and short month, as the Spend Review pages show dates. */
export function ukDate(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'not recorded';
  const d = typeof value === 'number' ? new Date(value * 1000) : new Date(value);
  if (Number.isNaN(d.getTime())) return 'not recorded';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** True when a stretch of work starts and ends on different days, as the page shows dates. */
export function spansDays(from: number | null, to: number | null): boolean {
  return from !== null && to !== null && ukDate(from) !== ukDate(to);
}

/** Active time in words: "18 hours", "1 hour", "45 minutes". */
export function workTime(secs: number): string {
  if (secs < 3600) {
    const m = Math.max(1, Math.round(secs / 60));
    return `${m} minute${m === 1 ? '' : 's'}`;
  }
  const h = Math.round(secs / 3600);
  return `${h} hour${h === 1 ? '' : 's'}`;
}

/**
 * How much work a kind of work's sessions were: "1 session running 24 Sept to 1 Oct, 18 hours of work",
 * "3 sessions, 4 hours of work", or just "2 sessions" under an hour. A session open for days reads as
 * the stretch of work it was rather than "1 session".
 */
export function sessionsFact(w: { sessions: number; activeSecs: number | null; firstAt: number | null; lastAt: number | null }): string {
  const count = `${w.sessions} session${w.sessions === 1 ? '' : 's'}`;
  const work = w.activeSecs !== null && w.activeSecs >= 3600 ? `${workTime(w.activeSecs)} of work` : null;
  if (w.sessions === 1 && spansDays(w.firstAt, w.lastAt)) {
    return `${count} running ${ukDate(w.firstAt)} to ${ukDate(w.lastAt)}${work ? `, ${work}` : ''}`;
  }
  return work ? `${count}, ${work}` : count;
}

/**
 * How sure a route is, best first: a save colleagues' results back up, then an untested trial
 * (price alone), then routes with no saving figure (a tool, long conversations), then a step up
 * to a dearer model, so it leads only where there is nothing else.
 * A proven save always outranks a trial, whatever the trial's (bigger, untested) saving.
 */
export function routeRank(r: { kind: string; direction?: string; estSavingUsd: number | null }): number {
  if (r.kind === 'model' && r.direction === 'save' && r.estSavingUsd !== null) return 0;
  if (r.kind === 'model' && r.direction === 'trial' && r.estSavingUsd !== null) return 1;
  return isStepUp(r) ? 3 : 2;
}

/** A move to a dearer model: worth knowing, but never a saving. */
export const isStepUp = (r: { kind: string; direction?: string }): boolean => r.kind === 'model' && r.direction === 'step_up';

type Routed = { topRoute?: { kind: string; direction?: string } | null };
/** Whether a person has a route that could cost less. A step up leads only when it is all they have. */
export const couldCostLess = (p: Routed): boolean => !!p.topRoute && !isStepUp(p.topRoute);
/** How many do: FinOps's Where to save, and Spend Review's figure, list and filter. */
export const peopleWhoCouldSave = (people: Routed[]): number => people.filter(couldCostLess).length;

/** Whole US dollars with separators ("$2,266"); a non-zero amount under a dollar reads "under $1". */
export function usdWhole(n: number): string {
  if (n !== 0 && Math.abs(n) < 1) return 'under $1';
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0 });
}

/** Below this much last month (at the same point in the month), a percentage means nothing: cents to dollars reads as +50,000%. */
const MIN_PRIOR_FOR_PERCENT = 1;

/**
 * How spend moved against last month, `pace` being the share of this month gone by (1 once it is
 * over). New only with no spend last month at all. `prior` 0 is a month of use with no price on it:
 * nothing to compare with.
 */
export type MonthChange =
  | { kind: 'none' } | { kind: 'new' } | { kind: 'flat' }
  /** Too little last month for a percentage: the difference in dollars. */
  | { kind: 'money'; usd: number }
  | { kind: 'times'; ratio: number }
  | { kind: 'pct'; delta: number };

export function monthChange(now: number, prior: number | null, pace: number): MonthChange {
  if (prior === null) return { kind: now > 0 ? 'new' : 'none' };
  if (prior <= 0) return { kind: 'none' };
  const base = prior * pace;
  if (base < MIN_PRIOR_FOR_PERCENT) return Math.abs(now - base) < 0.005 ? { kind: 'flat' } : { kind: 'money', usd: now - base };
  const ratio = now / base;
  if (ratio >= 3) return { kind: 'times', ratio };
  return Math.abs(ratio - 1) < 0.005 ? { kind: 'flat' } : { kind: 'pct', delta: ratio - 1 };
}

/**
 * Advice towards Claude Haiku 5.5, whose prompts over 100,000 tokens cost five times as much.
 * 'priced': the work re-reads long conversations, so its price and saving already use that rate.
 */
export type LongPrompts = 'noted' | 'priced';
export const LONG_PROMPTS_COST = 'prompts over 100,000 tokens cost five times as much';
export const LONG_PROMPTS_RATE = 'its rate for prompts over 100,000 tokens, five times its usual rate';
