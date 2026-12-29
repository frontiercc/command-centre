// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Data quality's times and its "All clear" (Developer Pulse admin). Client-safe.
import type { CodeHealth } from '@/lib/pulse/code/health';
import { planSilenceAlerts, SILENCE_LOOKBACK_SECS } from '@/lib/alerts/telemetry-silence';

/**
 * 'late': past its limit. 'stopped': has sent before, and nothing for over 14 days. 'paused': an admin
 * paused its sync. 'unchecked': the silence rule is switched off, so nothing says whether it is late.
 */
export type SourceState = 'recent' | 'late' | 'stopped' | 'never' | 'paused' | 'unchecked';
export interface PipelineTime { label: string; at: number | null; state: SourceState }

/** The roll-up runs hourly, day and night. */
const ROLLUP_LATE_MS = 2 * 3_600_000;

/**
 * Whether a source is late follows the telemetry-silence alert, with the same settings: working hours
 * only, so a quiet night or weekend is not late.
 */
export function pipelineTimes(health: CodeHealth, nowMs: number): { rollup: PipelineTime; telemetry: PipelineTime[] } {
  const nowS = Math.floor(nowMs / 1000);
  const source = (label: string, lastReceivedAt: number | null, paused = false): PipelineTime => ({
    label,
    at: lastReceivedAt === null ? null : lastReceivedAt * 1000,
    state: lastReceivedAt === null ? 'never'
      : paused ? 'paused'
      : nowS - lastReceivedAt > SILENCE_LOOKBACK_SECS ? 'stopped'
      : !(health.silence.hours > 0) ? 'unchecked'
      : planSilenceAlerts([{ key: label, label, lastReceivedAt }], nowS, health.silence).length > 0 ? 'late' : 'recent',
  });
  const lastRun = health.aggregatorLastRun ? new Date(health.aggregatorLastRun).getTime() : NaN;
  const ran = Number.isFinite(lastRun) ? lastRun : null;
  return {
    rollup: { label: 'Last hourly roll-up', at: ran, state: ran === null ? 'never' : nowMs - ran > ROLLUP_LATE_MS ? 'late' : 'recent' },
    telemetry: [
      source('Claude Code last received', health.lastCodeEvent),
      source('Claude Code metrics last received', health.lastOtelIngest),
      source('Claude Code model calls last received', health.lastMetaIngest),
      // Codex, once OpenAI is connected.
      ...(health.codex ? [source('Codex last received', health.codex.lastRecordAt, health.codex.paused)] : []),
    ],
  };
}

/**
 * What the green message may say: null when there is something to look at. It needs a recent roll-up,
 * no source late or stopped, and at least one arriving. With the silence rule off, nothing is claimed
 * about telemetry.
 */
export function allClearText(health: CodeHealth, nowMs: number): string | null {
  const { rollup, telemetry } = pipelineTimes(health, nowMs);
  const clean = health.unpricedModels.length === 0
    && health.zeroPricedModels.length === 0
    && health.estimatedModels.length === 0
    && health.unattributedOtel.rows === 0
    && health.orphanSessions === 0
    && health.malformedModelsJson === 0
    && rollup.state === 'recent'
    && !telemetry.some(t => t.state === 'late' || t.state === 'stopped')
    && telemetry.some(t => t.state === 'recent' || t.state === 'unchecked');
  if (!clean) return null;
  return health.silence.hours > 0
    ? 'All clear: every model priced, every metric attributed, and telemetry and the hourly roll-up up to date.'
    : 'Every model priced, every metric attributed, and the hourly roll-up up to date. Whether telemetry has stopped is not checked: that is switched off on System health.';
}
