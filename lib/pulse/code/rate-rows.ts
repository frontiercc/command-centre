// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Rates tab's rules, shared by the page and the server: which prices are the hub's own, and
// which a save refuses. Client-safe.
import type { ModelRate, ModelRates } from '@/lib/pulse/code/rates';

export const RATE_FIELDS = ['in', 'out', 'cacheWrite', 'cacheRead'] as const;

export const sameRate = (a: ModelRate, b: ModelRate): boolean =>
  RATE_FIELDS.every(k => Math.abs(a[k] - b[k]) < 1e-9);

/** Every price 0: the model would count as free. */
export const isZeroRate = (r: ModelRate): boolean => RATE_FIELDS.every(k => r[k] === 0);

/** What a save stores: added models, and built-in ones whose price was changed. */
export function ownRates(rates: ModelRates, builtIn: ModelRates): ModelRates {
  return Object.fromEntries(Object.entries(rates).filter(([model, r]) => !builtIn[model] || !sameRate(r, builtIn[model])));
}

/** A row as typed: blank until a price is entered. `saved` rows came from the server, so their model ID is fixed. */
export interface RateRow { saved: boolean; model: string; in: string; out: string; cacheWrite: string; cacheRead: string }

export const blankRow = (model = ''): RateRow => ({ saved: false, model, in: '', out: '', cacheWrite: '', cacheRead: '' });
export const rowOf = (model: string, r: ModelRate): RateRow =>
  ({ saved: true, model, in: String(r.in), out: String(r.out), cacheWrite: String(r.cacheWrite), cacheRead: String(r.cacheRead) });

/** The rows as prices, or why they cannot be saved. A row with no model name and no price is left out. */
export function ratesFromRows(rows: RateRow[]): { rates: ModelRates } | { error: string } {
  const rates: ModelRates = {};
  for (const row of rows) {
    const model = row.model.trim();
    const typed = RATE_FIELDS.map(k => row[k].trim());
    if (!model) {
      if (typed.every(t => t === '')) continue;
      return { error: 'Enter the model ID for every row with a price.' };
    }
    if (rates[model]) return { error: `${model} is listed twice.` };
    const values = typed.map(Number);
    if (typed.some(t => t === '') || values.some(v => !Number.isFinite(v) || v < 0)) {
      return { error: `Enter all four prices for ${model}.` };
    }
    const rate = { in: values[0], out: values[1], cacheWrite: values[2], cacheRead: values[3] };
    if (isZeroRate(rate)) return { error: zeroRateMessage(model) };
    rates[model] = rate;
  }
  return { rates };
}

export const zeroRateMessage = (model: string): string =>
  `${model} has no price: every figure is 0. Enter its price, or remove it.`;
