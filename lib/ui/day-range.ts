// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The first second of a date picker's day (YYYY-MM-DD) in the viewer's own time zone, as epoch seconds. */
export function dayStart(day: string): number {
  return Math.floor(new Date(`${day}T00:00:00`).getTime() / 1000);
}

/** The last second of that day: the one before the next day starts, so a clock change is allowed for. */
export function dayEnd(day: string): number {
  const next = new Date(`${day}T00:00:00`);
  next.setDate(next.getDate() + 1);
  next.setHours(0, 0, 0, 0);
  return Math.floor(next.getTime() / 1000) - 1;
}

/** Adds a page's From and To days to a request as `dateFrom` and `dateTo`, both days included. */
export function setDayRange(params: URLSearchParams, from: string, to: string): void {
  if (from) params.set('dateFrom', String(dayStart(from)));
  if (to) params.set('dateTo', String(dayEnd(to)));
}
