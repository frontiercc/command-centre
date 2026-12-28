// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Plain helpers for the FinOps page: money and tokens in words, data-quality notes and months.
import type { SurfaceSummary, SurfaceSpend } from '@/components/finance/SurfaceTiles';
import { splitTokens, tokensText } from '@/lib/ui/tokens';
import { surfaceName, usdWhole } from '@/lib/finance/spend-review-format';
import type { ChargebackReport, CodeTokens } from './types';

export const fmtUsd = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

/** Whole dollars for the page's figures; the cost-centre table keeps cents. */
export const fmtUsd0 = usdWhole;

const fmtTokens = (n: number) => n.toLocaleString('en-US');

export const hasTokens = (t: CodeTokens) => t.input + t.output + t.cacheWrite + t.cacheRead > 0;
export const tokenCounts = (t: CodeTokens) => { const s = splitTokens(t); return tokensText(s.tokens, s.cached); };
export const tokensBreakdown = (t: CodeTokens) =>
  `${fmtTokens(t.input)} in · ${fmtTokens(t.output)} out · ${fmtTokens(t.cacheWrite)} cache-write · ${fmtTokens(t.cacheRead)} cache-read`;

/** Native `title` tooltip text for the headline token count — one line per surface. */
export function surfaceTokensTitle(surfaces: SurfaceSummary): string {
  const line = (label: string, s: SurfaceSpend) =>
    s.basis === 'dormant'
      ? `${label}: dormant (not captured)`
      : `${label}: ${tokenCounts(s.tokens)}, ${tokensBreakdown(s.tokens)}`;
  if (surfaces.chatgpt && surfaces.codex) {
    return [
      line('Claude Chat', surfaces.chat), line('Claude Code', surfaces.code), line('Claude Cowork', surfaces.cowork),
      line('ChatGPT', surfaces.chatgpt), line('Codex', surfaces.codex),
    ].join('\n');
  }
  return [line('Chat', surfaces.chat), line('Code', surfaces.code), line('Cowork', surfaces.cowork)].join('\n');
}

/** "Claude Cowork and Codex": the products that could not be read, or null when all were. */
export function missingProducts(report: Pick<ChargebackReport, 'missing' | 'vendors'>): string | null {
  const names = (report.missing ?? []).map(p => surfaceName(p, report.vendors !== undefined));
  return names.length === 0 ? null : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** Plain-wording data-quality notes — only surfaced when there's something worth flagging. */
export function buildDataQualityNotes(report: ChargebackReport, includeUnallocated = true): string[] {
  const notes: string[] = [];
  const missing = missingProducts(report);
  if (missing) notes.push(`${missing} could not be read just now, so the spend on this page is incomplete and the month can't be exported or closed. Reload the page to try again.`);
  if (report.failed?.includes('lastMonth')) notes.push('Last month could not be read just now, so nothing here is compared with it.');
  // The figure strip already shows unallocated spend, so the warning under it leaves it out.
  if (includeUnallocated && report.unallocated.totalUsd > 0) {
    notes.push(`${fmtUsd0(report.unallocated.totalUsd)} is unallocated: no department, or no person, on file for it.`);
  }
  if (report.unpricedModels.length > 0) {
    notes.push(
      report.unpricedModels.length === 1
        ? `1 model has no rate set: add "${report.unpricedModels[0]}" in Admin.`
        : `${report.unpricedModels.length} models have no rate set: add them in Admin.`
    );
  }
  const openaiUnpriced = report.openaiUnpricedModels ?? [];
  if (openaiUnpriced.length > 0) {
    notes.push(
      openaiUnpriced.length === 1
        ? `1 ChatGPT or Codex model has no rate set, so its usage is not counted: add "${openaiUnpriced[0]}" in Admin → Developer Pulse → Rates.`
        : `${openaiUnpriced.length} ChatGPT or Codex models have no rate set, so their usage is not counted: add them in Admin → Developer Pulse → Rates.`
    );
  }
  const gap = report.coworkCostCoverage.total - report.coworkCostCoverage.withCost;
  if (gap > 0) {
    notes.push(`${gap} of ${report.coworkCostCoverage.total} Cowork requests are missing cost data.`);
  }
  return notes;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** The month before `period` ("2026-11" gives "October"), for the projection's comparison. */
export function priorMonthName(period: string): string {
  const m = Number(period.split('-')[1]);
  return m >= 1 && m <= 12 ? MONTH_NAMES[(m + 10) % 12] : 'last month';
}

/**
 * The projection against last month, in words. The percentage is the one
 * This month in cost already shows (insight.facts.projection.vsPriorPct),
 * rounded the same way.
 */
export function paceVsPrior(vsPriorPct: number | null | undefined, prior: string): string | null {
  if (vsPriorPct == null) return null;
  const r = Math.round(vsPriorPct);
  if (r === 0) return `About the same as ${prior}'s total`;
  return `${Math.abs(r)}% ${r < 0 ? 'less' : 'more'} than ${prior}'s total`;
}
