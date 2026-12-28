// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Which calendar months the spend pages offer: only those retention has not started to delete, so
// a month never shows as smaller than it was. A closed FinOps month is a frozen record, so it
// stays on FinOps and its trend however old it is; Spend Review reads the rows, so it does not.
import { eq } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { currentPeriod, monthBounds, shiftPeriod } from '@/lib/finance/period';

const MONTHS_OFFERED = 12;

/** Days, as the retention job reads the setting (lib/retention/cleanup.ts): 90 by default, 7 at least. */
export async function retentionDays(key: 'retentionCoworkDays' | 'retentionCodeDays'): Promise<number> {
  const days = parseInt(String((await getConfigValue(key)) || '90'), 10);
  return Number.isFinite(days) ? Math.max(7, days) : 90;
}

/** The current month and each earlier one still whole under both spend windows, newest first. */
export async function wholeMonths(nowS: number): Promise<string[]> {
  const days = Math.min(await retentionDays('retentionCoworkDays'), await retentionDays('retentionCodeDays'));
  const cutoff = nowS - days * 86_400;
  const out = [currentPeriod(nowS)];
  while (out.length < MONTHS_OFFERED) {
    const previous = shiftPeriod(out[out.length - 1], -1);
    if (monthBounds(previous).start < cutoff) break;
    out.push(previous);
  }
  return out;
}

/** What FinOps offers: whole months plus every closed one, newest first. */
export async function finopsMonths(nowS: number): Promise<string[]> {
  const db = await getTypedClient();
  const cp = schema.chargebackPeriods;
  const [whole, closed] = await Promise.all([
    wholeMonths(nowS),
    db.select({ period: cp.period }).from(cp).where(eq(cp.status, 'closed')),
  ]);
  return [...new Set([...whole, ...closed.map(c => c.period)])].sort().reverse();
}

/** The month before, to compare with; null when retention has started on it and it was never closed. */
export async function monthToCompare(period: string, nowS: number): Promise<string | null> {
  const previous = shiftPeriod(period, -1);
  return (await finopsMonths(nowS)).includes(previous) ? previous : null;
}

/** For a saved report on a month FinOps no longer offers: its figures are what is left, not what was spent. */
export async function partMonthNote(period: string, nowS: number): Promise<string> {
  return (await finopsMonths(nowS)).includes(period) ? ''
    : '\n\nSome of this month is past retention, so its figures are lower than what was spent.';
}
