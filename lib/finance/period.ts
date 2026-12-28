// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Calendar-month period helpers (UTC, epoch seconds). period = 'YYYY-MM'. */
export function monthBounds(period: string): { start: number; end: number } {
  const [y, m] = period.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1) / 1000;
  const end = Date.UTC(y, m, 1) / 1000; // first day of next month
  return { start, end };
}
export function currentPeriod(nowS: number): string {
  const d = new Date(nowS * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
export function isCurrentMonth(period: string, nowS: number): boolean {
  return period === currentPeriod(nowS);
}
/** True once the whole month is over, in UTC. */
export function monthEnded(period: string, nowS: number): boolean {
  return nowS >= monthBounds(period).end;
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** 'October 2026' for '2026-10'. */
export function monthLabel(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}
/** The month `by` months later (earlier when negative). */
export function shiftPeriod(period: string, by: number): string {
  const [y, m] = period.split('-').map(Number);
  return currentPeriod(Date.UTC(y, m - 1 + by, 1) / 1000);
}
