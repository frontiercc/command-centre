// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// lib/pulse/code/framework.ts
// Pure crosswalk: maps measured Developer Pulse signals onto DX Core 4 boxes.
// No IO, no LLM, no causation. Fit labels keep the measured/proxy/not-captured line honest.
import { formatModelLabel } from '@/lib/pulse/code/model-label';

export type FitLevel = 'measured' | 'proxy' | 'ai_judged' | 'ai_specific' | 'not_captured';
export type SpaceDim = 'activity' | 'efficiency' | 'performance' | 'satisfaction' | 'communication';

export interface CodeSignals {
  spendUsd: number | null;
  autonomyRatio: number | null;
  commitCount: number | null;
  prCount: number | null;
  linesAdded: number | null;
  linesRemoved: number | null;
  editAcceptCount: number | null;
  editRejectCount: number | null;
  frictionIndex: number | null;
  engagedHours: number | null;
  cacheHitRatio: number | null;
  hasWorkMix: boolean;
  /** The configured session classifier model (codeClassifierModel), named on the work mix cell. */
  classifierModel?: string | null;
  /**
   * Developer Pulse's view: Claude Code (the default), Codex ('openai') or both
   * ('all'). Only the wording changes, plus, in the Codex view, the signals
   * Codex never reports (pull requests, lines, edit decisions, engaged time)
   * read "not captured" rather than a figure.
   */
  vendor?: 'all' | 'claude' | 'openai';
}

export interface CrosswalkCell {
  label: string;
  value: string | null;
  fit: FitLevel;
  space: SpaceDim | null;
  note?: string;
}

export interface FrameworkBox {
  dimension: 'speed' | 'quality' | 'effectiveness' | 'impact';
  title: string;
  subtitle: string;
  cells: CrosswalkCell[];
  externalNote: string;
  /** The framework's own measures Command Centre cannot see (they come from other tooling). */
  notCaptured: string[];
}

/**
 * How much of a box's framework area Command Centre can see: its framework cells with a figure,
 * out of those cells plus the measures it cannot see. AI-specific cells sit outside the
 * frameworks, so they count on neither side.
 */
export function frameworkCoverage(box: FrameworkBox): { covered: number; total: number } {
  const inFramework = box.cells.filter(c => c.fit !== 'ai_specific');
  const covered = inFramework.filter(c => c.fit !== 'not_captured').length;
  return { covered, total: inFramework.length + box.notCaptured.length };
}

// Engaged hours is null-not-zero — a code_metrics row can exist with BOTH
// active-time columns NULL (the OTel metrics stream isn't configured on this
// instance), and that must render "—", never fabricate "0". Only compute
// once at least one side is present.
export function computeEngagedHours(userS: number | null, cliS: number | null): number | null {
  if (userS == null && cliS == null) return null;
  return ((userS ?? 0) + (cliS ?? 0)) / 3600;
}

const num = (n: number | null, digits = 0): string | null =>
  n === null || Number.isNaN(n) ? null : n.toLocaleString('en-US', { maximumFractionDigits: digits });

const pct = (n: number | null): string | null =>
  n === null || Number.isNaN(n) ? null : `${Math.round(n * 100)}%`;

const usd = (n: number | null): string | null =>
  n === null || Number.isNaN(n) ? null : `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

function acceptanceRate(accept: number | null, reject: number | null): number | null {
  if (accept === null || reject === null) return null;
  if (accept + reject === 0) return null;
  return accept / (accept + reject);
}

const CODEX_NOT_REPORTED = 'Codex does not report this.';

export function buildCrosswalk(s: CodeSignals): FrameworkBox[] {
  const accRate = acceptanceRate(s.editAcceptCount, s.editRejectCount);
  const codex = s.vendor === 'openai';
  /** In the Codex view, a signal Codex never sends is "not captured", never a figure. */
  const codexGap = (cell: CrosswalkCell): CrosswalkCell =>
    codex ? { ...cell, value: null, fit: 'not_captured', note: CODEX_NOT_REPORTED } : cell;
  /** On All, a signal only Claude Code sends says so: the page covers Codex too. */
  const claudeOnly = (note?: string) => (s.vendor === 'all' ? ['Claude Code only.', note].filter(Boolean).join(' ') : note);
  const sessionsIn = s.vendor === 'openai' ? 'Codex sessions' : s.vendor === 'all' ? 'Claude Code and Codex sessions' : 'Claude sessions';
  const spendLabel = s.vendor === 'openai' ? 'Codex spend (context)' : s.vendor === 'all' ? 'Claude and Codex spend (context)' : 'Claude spend (context)';

  return [
    {
      dimension: 'speed',
      title: 'Speed',
      subtitle: 'How fast is AI-assisted work moving?',
      externalNote:
        'Lead time and deployment frequency come from your CD pipeline. Connect DX to fill these.',
      notCaptured: ['Lead time', 'Deployment frequency'],
      cells: [
        { label: 'AI-assisted commits (30d)', value: num(s.commitCount), fit: 'proxy', space: 'activity',
          note: `Count of commits made inside ${sessionsIn}, not total delivery.` },
        codexGap({ label: 'Pull requests opened (30d)', value: num(s.prCount), fit: 'proxy', space: 'activity', note: claudeOnly() }),
        codexGap({ label: 'Code output (lines ±)', value:
            s.linesAdded === null && s.linesRemoved === null ? null
              : `${s.linesAdded === null ? 'added not measured' : `+${num(s.linesAdded)}`} / ${s.linesRemoved === null ? 'removed not measured' : `−${num(s.linesRemoved)}`}`,
          fit: 'proxy', space: 'activity', note: claudeOnly('Volume, not a productivity verdict.') }),
      ],
    },
    {
      dimension: 'quality',
      title: 'Quality',
      subtitle: 'Is the AI-assisted work landing cleanly?',
      externalNote:
        'Change-failure rate and time to restore come from your CI and incident tooling. Connect DX to fill these.',
      notCaptured: ['Change-failure rate', 'Time to restore'],
      cells: [
        codexGap({ label: 'Edit acceptance rate', value: pct(accRate), fit: 'proxy', space: 'performance',
          note: claudeOnly('Trust signal, not a change-failure rate.') }),
      ],
    },
    {
      dimension: 'effectiveness',
      title: 'Effectiveness',
      subtitle: 'Is the developer experience good?',
      externalNote:
        'The Developer Experience Index (DXI) is a survey signal Command Centre does not capture. Connect DX to fill this.',
      notCaptured: ['Developer Experience Index (DXI)'],
      cells: [
        codexGap({ label: 'Engaged AI time (hrs, 30d)', value: num(s.engagedHours), fit: 'proxy', space: 'efficiency', note: claudeOnly() }),
        { label: 'Cache efficiency', value: pct(s.cacheHitRatio), fit: 'ai_specific', space: 'efficiency',
          note: 'AI-specific cost efficiency, not a framework metric.' },
      ],
    },
    {
      dimension: 'impact',
      title: 'Impact',
      subtitle: 'Where is the effort going?',
      externalNote:
        'Business impact (% time on new capability vs maintenance) comes from your planning tooling. Connect DX to fill this.',
      notCaptured: ['Business impact'],
      cells: [
        s.hasWorkMix
          ? { label: 'AI-judged work mix', value: 'See Work Mix', fit: 'ai_judged', space: 'performance',
              note: `Judged by ${s.classifierModel ? formatModelLabel(s.classifierModel).label : 'the classifier'}: the one non-measured signal here.` }
          : { label: 'AI-judged work mix', value: null, fit: 'not_captured', space: 'performance',
              note: 'Session classifier is off. Enable it in Developer Pulse admin.' },
        { label: spendLabel, value: usd(s.spendUsd), fit: 'ai_specific', space: 'efficiency',
          note: 'AI cost, shown for context, in no framework box.' },
      ],
    },
  ];
}
