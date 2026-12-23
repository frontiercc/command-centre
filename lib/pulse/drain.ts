// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Shared drain helper for the two scheduled AI classifiers (Cowork's
// runClassifierJob, Code's runCodeClassifierJob) and their two admin
// "run now" buttons: keep running passes until the backlog is empty, nothing
// progresses, Claude cannot be reached, or the time is spent.
//
// Deliberately imports NOTHING from lib/ingestion/scheduler.ts, which
// imports ~25 job modules that touch the database at load time
// (test/scheduler-restart-generation.test.ts:10-13). Both admin routes
// import this file directly.

export interface DrainPassResult {
  /** Rows/sessions this pass selected as candidates, before classifying them. */
  selected: number;
  classified: number;
  failed: number;
  /**
   * Set when this pass's model call itself failed (rejected key, outage) —
   * as opposed to a parse failure or attempt-exhausted rows. The scheduler
   * records it as a job failure; without it a
   * rejected key read as a successful run.
   */
  apiError?: string;
}

/** How long the admin "Run now" buttons grade before answering. With GRACE_MS, under the minute after which load balancers drop a request. */
export const RUN_NOW_BUDGET_MS = 35_000;

/** How long calls already sent may take to come back once the time is spent. After it they are given up, and their work left for the next run. */
const GRACE_MS = 20_000;

export interface DrainOptions {
  /** How long this run may keep starting work, in ms. */
  budgetMs: number;
  /** Injectable clock for tests. Defaults to Date.now. */
  now?: () => number;
  /**
   * Re-checked before every pass and every model call. The scheduler passes
   * a closure over its generation counter here, so a demoted leader stops
   * rather than grading beside the newly elected one.
   */
  shouldContinue?: () => boolean;
}

export interface DrainResult {
  /** Number of passes actually run. */
  passes: number;
  classified: number;
  failed: number;
  /** Probably more to do, and Claude was answering: worth running again soon. */
  more: boolean;
  /** The last pass's apiError, if any pass's model call failed. */
  apiError?: string;
}

/** What a pass is given to keep to the run's time: ask mayContinue before each model call, and give calls up when signal fires. */
export interface PassLimits { mayContinue: () => boolean; signal: AbortSignal }

export type DrainPass = (limits: PassLimits) => Promise<DrainPassResult>;

/**
 * Run `runOnce` repeatedly until the queue is empty (selected === 0),
 * nothing progressed (classified === 0: a whole pass unreadable or out of
 * tries), Claude could not be used, or the time is spent. A run ends within
 * GRACE_MS of its budget, whatever its calls are doing.
 */
export async function drainJob(runOnce: DrainPass, opts: DrainOptions): Promise<DrainResult> {
  const now = opts.now ?? Date.now;
  const start = now();
  const inTime = () => now() - start < opts.budgetMs;
  const wanted = () => !opts.shouldContinue || opts.shouldContinue();
  const limits: PassLimits = { mayContinue: () => inTime() && wanted(), signal: AbortSignal.timeout(opts.budgetMs + GRACE_MS) };

  const total: DrainResult = { passes: 0, classified: 0, failed: 0, more: false };
  while (wanted()) {
    if (!inTime()) { total.more = true; break; }
    const result = await runOnce(limits);
    total.passes++;
    total.classified += result.classified;
    total.failed += result.failed;
    if (result.apiError) {
      total.apiError = result.apiError;
      total.more = total.classified > 0;
      break;
    }
    if (result.selected === 0) break;
    if (result.classified === 0) {
      // A pass whose time ran out before an answer came has not failed.
      total.more = result.failed === 0 && !inTime();
      break;
    }
  }
  return total;
}
