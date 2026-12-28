// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The From and To days on the Audit Log, the Access Audit Log and the data export: whole days, in
// the viewer's own time zone, with the To day included.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dayEnd, dayStart, setDayRange } from '@/lib/ui/day-range';

const zone = process.env.TZ;
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
const iso = (s: number) => new Date(s * 1000).toISOString();

describe('day range', () => {
  it.each([
    ['UTC', '2026-12-10T00:00:00.000Z', '2026-12-10T23:59:59.000Z'],
    ['America/New_York', '2026-12-10T05:00:00.000Z', '2026-12-11T04:59:59.000Z'],
    ['Asia/Tokyo', '2026-12-09T15:00:00.000Z', '2026-12-10T14:59:59.000Z'],
  ])('covers the whole day in %s', (tz, start, end) => {
    process.env.TZ = tz;
    expect(iso(dayStart('2026-12-10'))).toBe(start);
    expect(iso(dayEnd('2026-12-10'))).toBe(end);
  });

  it('allows for a clock change: 25 hours in London on 25 October 2026, 23 on 29 March', () => {
    process.env.TZ = 'Europe/London';
    expect(dayEnd('2026-10-25') + 1 - dayStart('2026-10-25')).toBe(25 * 3600);
    expect(dayEnd('2026-03-29') + 1 - dayStart('2026-03-29')).toBe(23 * 3600);
  });

  it('adds only the days chosen', () => {
    const p = new URLSearchParams();
    setDayRange(p, '', '');
    expect(p.toString()).toBe('');
    setDayRange(p, '', '2026-12-10');
    expect([...p.keys()]).toEqual(['dateTo']);
  });

  it.each(['app/audit/page.tsx', 'app/admin/access-audit/page.tsx', 'app/admin/data/page.tsx'])('%s uses it', (file) => {
    const src = readFileSync(file, 'utf8');
    expect(src).toContain('setDayRange(');
    expect(src).not.toContain("set('dateTo'");
  });
});
