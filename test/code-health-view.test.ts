// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Data quality says "All clear" only while telemetry and the hourly roll-up are up to date.
import { describe, it, expect } from 'vitest';
import { allClearText, pipelineTimes } from '@/lib/pulse/code/health-view';
import type { CodeHealth } from '@/lib/pulse/code/health';

const NOW = Date.UTC(2026, 9, 14, 12);
const hoursAgo = (h: number) => NOW / 1000 - h * 3600;
const clean: CodeHealth = {
  unpricedModels: [], zeroPricedModels: [], estimatedModels: [], unattributedOtel: { rows: 0, distinctEmails: 0 },
  orphanSessions: 0, malformedModelsJson: 0,
  silence: { hours: 3, timeZone: 'Europe/London', startHour: 8, endHour: 18 },
  aggregatorLastRun: new Date(NOW - 3_600_000).toISOString(), lastCodeEvent: hoursAgo(1), lastOtelIngest: hoursAgo(1), lastMetaIngest: hoursAgo(1), codex: null,
};

const allClear = (h: CodeHealth, now: number) => allClearText(h, now) !== null;

describe('All clear', () => {
  it('is said when nothing needs fixing and everything is recent', () => expect(allClear(clean, NOW)).toBe(true));
  it('is not said when telemetry stopped, however clean the figures', () => {
    expect(allClear({ ...clean, lastCodeEvent: hoursAgo(24 * 21), lastOtelIngest: hoursAgo(24 * 21), lastMetaIngest: hoursAgo(24 * 21) }, NOW)).toBe(false);
    expect(allClear({ ...clean, codex: { lastRecordAt: hoursAgo(24 * 5) } }, NOW)).toBe(false);
    expect(allClear({ ...clean, lastCodeEvent: null, lastOtelIngest: null, lastMetaIngest: null }, NOW)).toBe(false);
  });
  it('is not said when the roll-up is late or never ran', () => {
    expect(allClear({ ...clean, aggregatorLastRun: new Date(NOW - 5 * 3_600_000).toISOString() }, NOW)).toBe(false);
    expect(allClear({ ...clean, aggregatorLastRun: null }, NOW)).toBe(false);
  });
  it('is not said with a model priced at $0, and is with a source that was never used', () => {
    expect(allClear({ ...clean, zeroPricedModels: [{ model: 'm', sessions: 1 }] }, NOW)).toBe(false);
    expect(allClear({ ...clean, lastOtelIngest: null, codex: { lastRecordAt: null } }, NOW)).toBe(true);
  });
  it('gives the times whatever the answer', () => {
    const t = pipelineTimes(clean, NOW);
    expect(t.rollup.at).toBe(NOW - 3_600_000);
    expect(t.telemetry.map(x => x.state)).toEqual(['recent', 'recent', 'recent']);
  });

  /** Everything last received at `last`, looked at at `now`, with the roll-up on time. */
  const at = (last: number, now: number, over: Partial<CodeHealth> = {}) => allClear({
    ...clean, aggregatorLastRun: new Date(now - 3_600_000).toISOString(),
    lastCodeEvent: last / 1000, lastOtelIngest: last / 1000, lastMetaIngest: last / 1000, ...over }, now);
  const friday = Date.UTC(2026, 9, 16, 16, 30); // 17:30 in London

  it('stays through a quiet night and weekend, and goes after the working hours an admin set', () => {
    expect(at(friday, Date.UTC(2026, 9, 18, 12))).toBe(true); // Sunday
    expect(at(friday, Date.UTC(2026, 9, 19, 7, 30))).toBe(true); // Monday 08:30
    expect(at(friday, Date.UTC(2026, 9, 19, 10))).toBe(false); // Monday 11:00: 3.5 working hours
    expect(at(friday, Date.UTC(2026, 9, 19, 10), { silence: { ...clean.silence, hours: 6 } })).toBe(true);
  });
  it('a source that has sent before and stopped weeks ago is never green, whatever else is arriving', () => {
    const h = { ...clean, codex: { lastRecordAt: hoursAgo(24 * 21) } };
    expect(allClear(h, NOW)).toBe(false);
    expect(pipelineTimes(h, NOW).telemetry[3].state).toBe('stopped');
  });
  it('a paused sync is said to be paused, and does not count against it', () => {
    const h = { ...clean, codex: { lastRecordAt: hoursAgo(24 * 21), paused: true as const } };
    expect(allClear(h, NOW)).toBe(true);
    expect(pipelineTimes(h, NOW).telemetry[3].state).toBe('paused');
  });
  it('with the silence rule switched off, claims nothing about telemetry', () => {
    const h = { ...clean, silence: { ...clean.silence, hours: 0 } };
    expect(allClearText(h, NOW)).toContain('is not checked');
    expect(allClearText(h, NOW)).not.toContain('All clear');
    expect(pipelineTimes(h, NOW).telemetry[0].state).toBe('unchecked');
    expect(at(friday, friday + 20 * 86_400_000, { silence: h.silence })).toBe(false);
  });
});
