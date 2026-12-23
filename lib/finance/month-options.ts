// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The month picker's options, from the months the server offers (lib/finance/months.ts). Client-safe.
import { currentPeriod } from '@/lib/finance/period';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface MonthOption { value: string; label: string }

/** The current calendar month (UTC), which every page opens on. */
export const thisMonth = (): string => currentPeriod(Math.floor(Date.now() / 1000));

/** The month a link asks for, or this month when it names none. */
export function monthFromLink(asked: string | null): string {
  return asked && /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : thisMonth();
}

export function monthOption(period: string): MonthOption {
  const [y, m] = period.split('-').map(Number);
  const name = `${MONTH_NAMES[m - 1]} ${y}`;
  return { value: period, label: period === thisMonth() ? `${name} (month to date)` : name };
}

/** Newest first. Before the server has answered, only the month on show. */
export function monthOptions(offered: string[] | undefined, showing: string): MonthOption[] {
  return (offered?.length ? offered : [showing]).map(monthOption);
}
