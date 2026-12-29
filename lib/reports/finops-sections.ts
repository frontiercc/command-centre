// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Deterministic FinOps section for the governance report. Mirrors the shape of
// compliance-sections.ts: every number is rendered HERE, in code, and the
// generator injects the finished markdown with "include EXACTLY as provided,
// do not modify" — the model never restates a figure.
//
// PERIOD NOTE: the chargeback engine is keyed on a CALENDAR MONTH ('YYYY-MM')
// because that is the unit finance bills on, and closed periods store an
// immutable snapshot against it. Reports run over an arbitrary start/end. We
// therefore resolve the month containing the report's END date and say so in
// the output rather than silently implying the figures match the report window.
import { includesEstimate } from '@/lib/finance/estimated';
import { partMonthNote } from '@/lib/finance/months';
import { buildChargeback, type ChargebackReport, type SurfaceSpend } from '@/lib/finance/chargeback';
import { peopleIn, unmatchedUsd } from '@/lib/finance/unmatched';
import { splitTokens, tokensText } from '@/lib/ui/tokens';
import { buildModelEfficiency, type ModelEfficiencyReport } from '@/lib/finance/model-efficiency';
import { officeSpendByUser, summariseOfficeSpend, type OfficeSpendSummary } from '@/lib/finance/office-spend';
import { monthBounds } from '@/lib/finance/period';
import { productFullName } from '@/lib/pulse/cowork/products';
import { getConfigValue } from '@/lib/config';

/** `YYYY-MM` for the month containing an ISO date string. */
export function monthOf(isoDate: string): string {
  const d = new Date(isoDate);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Whether the report window sits entirely inside the resolved month. */
export function periodMatchesMonth(periodStart: string, periodEnd: string): boolean {
  return monthOf(periodStart) === monthOf(periodEnd);
}

function usd(n: number): string {
  return `$${n.toFixed(2)}`;
}

/** Null renders as an em-less "not measured" — never a fabricated $0. */
function usdOrNone(n: number | null): string {
  return n === null ? 'not measured' : usd(n);
}

function pct(ratio: number | null): string {
  return ratio === null ? 'not measured' : `${Math.round(ratio * 100)}%`;
}

function tokens(n: number): string {
  return n.toLocaleString('en-GB');
}

function surfaceLine(label: string, s: SurfaceSpend): string {
  const t = splitTokens(s.tokens);
  if (s.basis === 'dormant') {
    return `| ${label} | not captured on this deployment | not captured | not captured |`;
  }
  const spend = s.usd === null ? 'not measured' : usd(s.usd);
  const suffix = s.basis === 'estimate' ? ' (estimated)' : s.basis === 'openai_rates' ? " (at OpenAI's USD token rates)" : '';
  return `| ${label} | ${spend}${suffix} | ${tokens(t.tokens)} | ${tokens(t.cached)} |`;
}

function costCentreTable(report: ChargebackReport): string {
  if (report.costCentres.length === 0) {
    return 'No cost centres are configured. All spend appears under Unallocated.';
  }
  if (report.vendors) {
    const rows = report.costCentres
      .map(c => `| ${c.name} | ${c.code ?? 'none'} | ${usd(c.totalUsd)} | ${usd(c.codeUsd)} | ${usd(c.coworkUsd)} | ${usd(c.chatgptUsd ?? 0)} | ${usd(c.codexUsd ?? 0)} |`)
      .join('\n');
    return `| Cost centre | GL code | Total | Claude Code | Claude Cowork | ChatGPT | Codex |
|---|---|---|---|---|---|---|
${rows}`;
  }
  const rows = report.costCentres
    .map(c => `| ${c.name} | ${c.code ?? 'none'} | ${usd(c.totalUsd)} | ${usd(c.codeUsd)} | ${usd(c.coworkUsd)} |`)
    .join('\n');
  return `| Cost centre | GL code | Total | Code | Cowork |
|---|---|---|---|---|
${rows}`;
}

function modelEfficiencyBlock(label: string, r: ModelEfficiencyReport): string {
  if (!r.hasData) {
    return `**${label}:** no priced activity in this period.`;
  }
  const topModels = r.spendByModel
    .slice(0, 5)
    .map(m => `- ${m.model}: ${usd(m.spendUsd)} (${tokensText(m.tokens, m.cachedTokens, tokens)})`)
    .join('\n');

  const c = r.costByType;
  return `**${label}**

Spend by model (priced models only):
${topModels}

Cost by token class: input ${usd(c.inputUsd)}, output ${usd(c.outputUsd)}, cache write ${usd(c.cacheWriteUsd)}, cache read ${usd(c.cacheReadUsd)}${c.unclassifiedUsd > 0 ? `, unclassified ${usd(c.unclassifiedUsd)}` : ''}.

Cache efficiency: ${pct(r.cacheEfficiency.ratio)} of input-side tokens served from cache.`;
}

function dataQualityNotes(report: ChargebackReport, effs: ModelEfficiencyReport[]): string {
  const notes: string[] = [];

  if (includesEstimate(report)) notes.push('- Claude Code spend is **estimated**: measured tokens at list price. Treat it as visibility, not billing.');
  if (report.estimated) {
    notes.push(
      '- Some spend is **estimated**: provider-decorated model IDs (Bedrock or Vertex) are priced at Anthropic list rates, which differ from actual provider billing. Treat these figures as visibility, not billing.',
    );
  }

  const unpriced = new Set<string>([...report.unpricedModels, ...effs.flatMap(e => e.unpricedModels)]);
  if (unpriced.size > 0) {
    notes.push(
      `- ${unpriced.size} model${unpriced.size === 1 ? '' : 's'} in use ${unpriced.size === 1 ? 'has' : 'have'} no configured rate and ${unpriced.size === 1 ? 'is' : 'are'} excluded from spend rather than counted as zero: ${[...unpriced].join(', ')}.`,
    );
  }

  if (report.vendors) {
    notes.push(
      "- ChatGPT and Codex spend is priced from token usage at OpenAI's published USD rates for token-based Enterprise contracts; credit-based contracts, negotiated discounts and seat fees are not reflected.",
    );
    const openaiUnpriced = report.openaiUnpricedModels ?? [];
    if (openaiUnpriced.length > 0) {
      notes.push(
        `- ${openaiUnpriced.length} ChatGPT or Codex model${openaiUnpriced.length === 1 ? '' : 's'} ${openaiUnpriced.length === 1 ? 'has' : 'have'} no configured rate and ${openaiUnpriced.length === 1 ? 'is' : 'are'} excluded from spend rather than counted as zero: ${openaiUnpriced.join(', ')}.`,
      );
    }
  }

  const cov = report.coworkCostCoverage;
  if (cov.total > 0 && cov.withCost < cov.total) {
    notes.push(
      `- Cowork cost coverage is ${cov.withCost} of ${cov.total} records; the remainder carry no cost value and contribute nothing to the total.`,
    );
  }

  if (report.monthToDate) {
    notes.push('- This month is still in progress, so the figures are month-to-date and will rise.');
  }

  if (report.status === 'closed') {
    notes.push('- This period is **closed**: the figures are an immutable snapshot taken at close and are not recomputed.');
  }

  if (notes.length === 0) {
    notes.push('- No pricing gaps or coverage caveats apply to this period.');
  }

  return notes.join('\n');
}

/**
 * Claude in Office and Google: an estimate on its own, never in the totals above (they
 * sends tokens but no cost; lib/finance/office-spend.ts prices them from the
 * admin rates). Only apps with activity are listed; nothing when there is none.
 */
export function officeBlock(office: OfficeSpendSummary | null | undefined): string {
  if (!office || !office.hasOffice) return '';
  const rows = office.byProduct.filter(p => p.calls > 0).map(p => {
    const t = p.tokens.inputTokens + p.tokens.outputTokens;
    const cached = p.tokens.cacheReadTokens + p.tokens.cacheCreationTokens;
    return `| ${productFullName(p.product)} | ${p.people} | ${tokens(p.calls)} | ${tokens(t)} | ${tokens(cached)} | ${p.usd === null ? 'not priced' : `about ${usd(p.usd)}`} |`;
  });
  const unpriced = office.total.unpricedModels.length > 0
    ? ` Not priced, so left out: ${office.total.unpricedModels.join(', ')}.`
    : '';
  return `### Claude in Office and Google (estimate)

Claude in Excel, Word, PowerPoint, Outlook and Google Sheets, Docs and Slides send tokens but no cost, so this is the tokens priced from the model rates on Admin → Developer Pulse. It is an estimate, for visibility, not billing, and is not included in any total above.${unpriced}

| App | People | Model calls | Tokens | Cached tokens | Spend (estimate) |
|---|---|---|---|---|---|
${rows.join('\n')}
`;
}

/**
 * Pure renderer — all formatting decisions live here so the section can be
 * tested against fixtures without touching a database.
 */
export function renderFinopsSection(
  report: ChargebackReport,
  codeEff: ModelEfficiencyReport,
  coworkEff: ModelEfficiencyReport,
  periodStart: string,
  periodEnd: string,
  openaiEff: { chatgpt: ModelEfficiencyReport; codex: ModelEfficiencyReport } | null = null,
  office: OfficeSpendSummary | null = null,
): string {
  const period = monthOf(periodEnd);
  const officeText = officeBlock(office);
  const unallocatedPeople = peopleIn(report.unallocated.users);
  const noPersonUsd = unmatchedUsd(report.unallocated.users);

  const scopeNote = periodMatchesMonth(periodStart, periodEnd)
    ? `Figures cover the calendar month **${period}**.`
    : `The report window spans more than one calendar month. Cost is billed and reconciled per month, so the figures below cover the calendar month **${period}** (the month containing the report end date), not the full report window.`;

  const s = report.surfaces;

  return `## Cost & Chargeback

${scopeNote}

**Total attributed spend: ${usd(report.grandTotalUsd)}**${includesEstimate(report) ? ' (partly estimated; see data quality below)' : ''}${report.vendors ? `: Claude ${usd(report.vendors.claudeUsd)}, OpenAI ${usd(report.vendors.openaiUsd)}` : ''}

### Spend by surface

| Surface | Spend | Tokens | Cached tokens |
|---|---|---|---|
${s.chatgpt && s.codex
    ? [surfaceLine('Claude Chat', s.chat), surfaceLine('Claude Code', s.code), surfaceLine('Claude Cowork', s.cowork), surfaceLine('ChatGPT', s.chatgpt), surfaceLine('Codex', s.codex)].join('\n')
    : [surfaceLine('Chat', s.chat), surfaceLine('Code', s.code), surfaceLine('Cowork', s.cowork)].join('\n')}
| **Total** | **${usd(s.total.usd)}** | **${tokens(splitTokens(s.total.tokens).tokens)}** | **${tokens(splitTokens(s.total.tokens).cached)}** |

${officeText ? `${officeText}\n` : ''}### Spend by cost centre

${costCentreTable(report)}

Unallocated (users with no department or no matching cost centre): **${usd(report.unallocated.totalUsd)}** across ${unallocatedPeople} user${unallocatedPeople === 1 ? '' : 's'}${noPersonUsd > 0 ? `, of which ${usd(noPersonUsd)} has no person on it` : ''}.

### Model efficiency

${modelEfficiencyBlock(openaiEff ? 'Claude Code' : 'Code', codeEff)}

${modelEfficiencyBlock(openaiEff ? 'Claude Cowork' : 'Cowork', coworkEff)}
${openaiEff ? `
${modelEfficiencyBlock('ChatGPT (spend by kind of work estimated: OpenAI reports cost per hour)', openaiEff.chatgpt)}

${modelEfficiencyBlock('Codex', openaiEff.codex)}
` : ''}
Cache savings this period: ${usdOrNone(report.cacheSavingsUsd)}.

### Data quality

${dataQualityNotes(report, openaiEff ? [codeEff, coworkEff, openaiEff.chatgpt, openaiEff.codex] : [codeEff, coworkEff])}`;
}

/**
 * Build the FinOps section. Reads only — never writes, never closes a period.
 * Returns finished markdown for verbatim injection.
 */
export async function buildFinopsSection(periodStart: string, periodEnd: string): Promise<string> {
  const period = monthOf(periodEnd);
  const report = await buildChargeback(period);
  const [codeEff, coworkEff] = await Promise.all([
    buildModelEfficiency('code', period),
    buildModelEfficiency('cowork', period),
  ]);
  const openaiEff = report.vendors
    ? { chatgpt: await buildModelEfficiency('chatgpt', period), codex: await buildModelEfficiency('codex', period) }
    : null;
  return renderFinopsSection(report, codeEff, coworkEff, periodStart, periodEnd, openaiEff, await reportOfficeSpend(period))
    + await partMonthNote(period, Math.floor(Date.now() / 1000));
}

/** The month's Office estimate for a report, or null when hidden (Admin → Work Pulse) or failing. */
export async function reportOfficeSpend(period: string): Promise<OfficeSpendSummary | null> {
  try {
    if ((await getConfigValue('claudeInOfficeShown')) === 'false') return null;
    const { start, end } = monthBounds(period);
    return summariseOfficeSpend(await officeSpendByUser(start, end));
  } catch {
    return null; // the Office line is extra; never break the section over it
  }
}
