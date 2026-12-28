// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The coaching actions the board pack counts: done, aimed at a figure, and that figure still counted the same way. */
import type { PlanAction } from '@/lib/pulse/coaching-core';

export interface Tried { measure: string | null; before: number | null; now: number | null; result: string | null; doneAt: number }

export function tried(actions: PlanAction[]): Tried[] {
  return actions
    .flatMap(a => (a.done && a.done.measure && !a.done.notComparable ? [a.done] : []))
    .map(d => ({ measure: d.measure, before: d.before, now: d.now, result: d.result, doneAt: d.at }))
    .sort((x, y) => y.doneAt - x.doneAt);
}
