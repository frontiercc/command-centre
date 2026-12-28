// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Deterministic Spend Review section for the report: who spends what on which
// kind of work, the better routes for each of the biggest spenders, the most
// efficient people, and (with the admin key) Anthropic limits and requests for
// more usage. Every number is rendered HERE and injected verbatim; the model
// never restates a figure. Names individuals: the section is
// admin and manager only, like FinOps.
//
// PERIOD: Spend Review works on a calendar month (UTC), so the section covers
// the month containing the report's END date and says so, as FinOps does.
import { monthToCompare, partMonthNote } from '@/lib/finance/months';
import { buildSpendReviewIndex, buildSpendReview, shareColleagues, EFFICIENCY_MIN_SESSIONS, type SpendReviewIndex, type SpendReview, type ReviewRoute, type EfficiencyEntry } from '@/lib/finance/spend-review';
import { getSpendLimits, indexByEmail, primaryRow, shareUsed, NEAR_LIMIT_SHARE, type SpendLimitsSnapshot } from '@/lib/anthropic/spend-limits';
import { formatModelLabel } from '@/lib/pulse/code/model-label';
import { monthOf, periodMatchesMonth, reportOfficeSpend } from '@/lib/reports/finops-sections';
import { productFullName } from '@/lib/pulse/cowork/products';
import type { OfficeSpendSummary } from '@/lib/finance/office-spend';
import { currentPeriod } from '@/lib/finance/period';
import { logError } from '@/lib/api/errors';
import { gapPct, LONG_PROMPTS_COST, LONG_PROMPTS_RATE, monthChange, surfaceName } from '@/lib/finance/spend-review-format';
import { getConnectedProducts } from '@/lib/sources/connected';
import { isOpenAiOnly, type ConnectedProducts } from '@/lib/sources/connected-shared';
import { topTierName } from '@/lib/pulse/tier-names';
import { getTierNames } from '@/lib/pulse/tier-config';
import { getCodeTierNames } from '@/lib/pulse/code/weekly-tiers';

/** The biggest spenders whose advice is spelled out person by person. */
export const REPORT_PEOPLE = 10;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function monthName(period: string): string {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
function usd(n: number): string {
  return n >= 100 ? `$${Math.round(n).toLocaleString('en-GB')}` : `$${n.toFixed(2)}`;
}
function pct(r: number | null): string {
  return r === null ? 'not measured' : `${Math.round(r * 100)}%`;
}
function model(m: string): string {
  return formatModelLabel(m).label;
}
/** Share of a month gone by at `nowMs` (1 for a month already over), so a month in progress is
 *  compared with last month at the same pace, as the Spend Review page does. */
export function monthElapsed(period: string, nowMs: number): number {
  const [y, m] = period.split('-').map(Number);
  const start = Date.UTC(y, m - 1, 1);
  const end = Date.UTC(y, m, 1);
  return Math.min(1, Math.max(0.01, (nowMs - start) / (end - start)));
}

function change(period: string, now: number, prior: number | null, pace: number, priorKept = true, priorCouldNotBeRead = false): string {
  if (priorCouldNotBeRead) return 'last month could not be read, so no change is shown';
  if (!priorKept) return 'last month is past retention, so no change is shown';
  const against = pace < 1 ? "last month's pace" : 'last month';
  const c = monthChange(now, prior, pace);
  switch (c.kind) {
    case 'none': return 'not measured';
    case 'new': return `new in ${monthName(period)}`;
    case 'flat': return `flat on ${against}`;
    case 'money': return `${c.usd > 0 ? 'up' : 'down'} ${usd(Math.abs(c.usd))} on ${against}`;
    case 'times': return `${c.ratio.toFixed(1)} times ${against}`;
    case 'pct': return `${c.delta > 0 ? 'up' : 'down'} ${Math.round(Math.abs(c.delta) * 100)}% on ${against}`;
  }
}

/** One plain sentence per suggestion. */
export function routeSentence(r: ReviewRoute): string {
  if (r.kind === 'tool') {
    return `use the ${r.name} ${r.toolType}: ${r.peerUsers} colleagues use it in ${pct(r.peerSessionShare)} of their sessions of this work`;
  }
  if (r.kind === 'context') {
    return `long conversations: ${pct(r.rereadShare)} of this cost is re-reading earlier conversation, against ${pct(r.peerRereadShare)} for colleagues; a fresh session for each new piece of work would cut it`;
  }
  const saving = r.estSavingUsd !== null ? `, about ${usd(r.estSavingUsd)}${r.savingShare !== null ? ` (${pct(r.savingShare)} of this work)` : ''} less at list price (estimate)` : '';
  const long = r.longPrompts === 'priced' ? `; much of this work re-reads long conversations, so this is at ${LONG_PROMPTS_RATE}` : r.longPrompts ? `; ${LONG_PROMPTS_COST}` : '';
  if (r.direction === 'save') {
    return `save with ${model(r.toModel)} instead of ${model(r.fromModel)}: ${pct(r.priceRatio)} of the price per token, backed by ${r.to.sessions} colleague sessions of this work${saving}${long}`;
  }
  if (r.direction === 'trial') {
    return `worth a trial: ${model(r.toModel)} at ${pct(r.priceRatio)} of ${model(r.fromModel)}'s price per token; too few colleagues use it for this work to show results${saving}${long}`;
  }
  return `worth trying ${model(r.toModel)}: colleagues' sessions on it reach the outcome ${pct(r.to.rate)} of the time against ${pct(r.from.rate)}, over ${r.to.sessions} sessions, at ${r.priceRatio.toFixed(1)} times the price`;
}

export interface SpendReviewSectionInput {
  period: string;
  periodStart: string;
  periodEnd: string;
  index: SpendReviewIndex;
  reviews: SpendReview[];
  /** Anthropic limits, only for the current month. */
  limits: SpendLimitsSnapshot | null;
  /** Share of the month gone by (1 for a past month); changes are against last month at this pace. */
  pace?: number;
  /**
   * The efficiency boards shown (chooseEfficiencyBoards), each with its month:
   * last month's while this month has nobody ranked yet. Absent: this month's
   * boards from `index`, Claude's always and OpenAI's with OpenAI spend.
   */
  boards?: EfficiencyBoard[];
  /** Last month was needed for a board nobody is on yet, and could not be read. */
  priorBoardsFailed?: boolean;
  /** Claude in Office this month: an estimate, never in the totals. Null when none or hidden. */
  office?: OfficeSpendSummary | null;
  /** What this customer calls the top tier (topTierName). Absent: the shipped name. */
  topTier?: string;
}

export type BoardVendor = 'claude' | 'openai';
/** One "Most efficient" board: one vendor's work only, never mixed. */
export interface EfficiencyBoard { vendor: BoardVendor; rows: EfficiencyEntry[]; period: string }

const BOARD_NAME: Record<BoardVendor, string> = { claude: 'Claude', openai: 'ChatGPT and Codex' };
const BOARD_WORK: Record<BoardVendor, string> = { claude: 'Claude Code and Cowork', openai: 'ChatGPT and Codex' };

type BoardSource = Pick<SpendReviewIndex, 'openai' | 'efficiency'> & { efficiencyOpenai?: EfficiencyEntry[] };

/**
 * Which boards the section carries, as the Spend Review page and route show
 * them: Claude's unless only OpenAI is connected; OpenAI's when it is
 * connected and shown (or its spend shows). Each board falls back to last
 * month on its own while this month has nobody ranked (`prior` is last
 * month's index, passed only for the current month).
 */
export function chooseEfficiencyBoards(opts: {
  period: string;
  index: BoardSource;
  prior: (BoardSource & { period: string }) | null;
  connected: ConnectedProducts | null;
}): EfficiencyBoard[] {
  const { period, index, prior, connected } = opts;
  const openaiOnly = isOpenAiOnly(connected);
  const pick = (vendor: BoardVendor, now: EfficiencyEntry[], before: EfficiencyEntry[] | undefined): EfficiencyBoard =>
    now.length === 0 && prior && before?.length ? { vendor, rows: before, period: prior.period } : { vendor, rows: now, period };
  const boards: EfficiencyBoard[] = [];
  if (!openaiOnly) boards.push(pick('claude', index.efficiency, prior?.efficiency));
  if (openaiOnly || connected?.openai || index.openai) boards.push(pick('openai', index.efficiencyOpenai ?? [], prior?.efficiencyOpenai));
  return boards;
}

/** One line on Claude in Office: priced from the model rates, kept out of every total. */
export function officeSentence(office: OfficeSpendSummary | null | undefined): string | null {
  if (!office || !office.hasOffice) return null;
  const apps = office.byProduct.filter(p => p.calls > 0)
    .map(p => `${productFullName(p.product)} ${p.usd === null ? 'not priced' : `about ${usd(p.usd)}`}`);
  const total = office.total.usd === null ? 'not priced' : `about **${usd(office.total.usd)}**`;
  const unpriced = office.total.unpricedModels.length ? ` Not priced, so left out: ${office.total.unpricedModels.join(', ')}.` : '';
  return `Claude in Office and Google (an estimate from the model rates, not included above): ${total} across ${office.total.people} ${office.total.people === 1 ? 'person' : 'people'} (${apps.join(', ')}).${unpriced}`;
}

/** Pure renderer: everything the section says comes from `input`. */
export function renderSpendReviewSection(input: SpendReviewSectionInput): string {
  const { index, reviews, period } = input;
  const s = index.summary;
  const pace = input.pace ?? 1;
  const boards = input.boards ?? chooseEfficiencyBoards({ period, index, prior: null, connected: null });
  const out: string[] = [];
  out.push(`### Spend Review: ${monthName(period)}`);
  const sources = index.openai
    ? "Measured by Command Centre from Claude Code and Cowork telemetry, plus ChatGPT and Codex from OpenAI's Compliance API priced at OpenAI's USD token rates (Claude Chat is not included; ChatGPT spend per conversation is an estimate, since OpenAI reports cost per hour)."
    : 'Measured by Command Centre from Code and Cowork telemetry (Chat is not included).';
  out.push(periodMatchesMonth(input.periodStart, input.periodEnd)
    ? `Figures cover ${monthName(period)}. ${sources} Kind of work is AI-judged; savings are estimates at list price.`
    : `Spend Review works by calendar month, so these figures cover ${monthName(period)}, the month containing the report's end date, not the full report window. ${sources} Kind of work is AI-judged; savings are estimates at list price.`);

  const officeLine = officeSentence(input.office);
  const unmatched = s.unmatchedUsd ?? 0;
  if (index.people.length === 0) {
    out.push(unmatched > 0 ? `Total measured spend: **${usd(s.totalUsd)}**, none of it with a person on it.` : 'No measured spend in this month.');
    if (officeLine) out.push(`- ${officeLine}`);
    return out.join('\n\n');
  }

  out.push('#### Where the money goes');
  const bullets = [
    `Total measured spend: **${usd(s.totalUsd)}**, ${change(period, s.totalUsd, s.priorTotalUsd, pace, s.priorKept, s.priorCouldNotBeRead)}, across ${s.people} people.`,
    unmatched > 0 ? `${usd(unmatched)} of the total has no person on it, so it is in nobody's figures below.` : null,
    s.halfSpendPeople !== null ? `${s.halfSpendPeople} ${s.halfSpendPeople === 1 ? 'person accounts' : 'people account'} for half of it.` : null,
    s.topWork.length ? `Biggest kinds of work: ${s.topWork.map(w => `${w.label} (${surfaceName(w.surface, index.openai)}, ${pct(w.share)})`).join(', ')}.` : null,
    s.orgRereadShare !== null ? `${pct(s.orgRereadShare)} of the month's ${index.openai ? 'Claude ' : ''}cost is Claude re-reading earlier conversation on every message.` : null,
    officeLine,
  ].filter(Boolean) as string[];
  out.push(bullets.map(b => `- ${b}`).join('\n'));

  out.push('#### Biggest spenders');
  const top = [...index.people].sort((a, b) => b.totalUsd - a.totalUsd).slice(0, REPORT_PEOPLE);
  out.push(['| Person | Department | Spend | Main kind of work | Change | Suggestions |', '|---|---|---|---|---|---|',
    ...top.map(p => `| ${p.displayName} | ${p.department ?? 'no department'} | ${p.unpricedOnly ? 'not priced' : usd(p.totalUsd)} | ${p.mainWork ? `${p.mainWork.label} (${pct(p.mainWork.share)})` : p.totalUsd > 0 ? 'not classified yet' : 'not measured'} | ${s.priorCouldNotBeRead ? 'could not be read' : s.priorKept === false ? 'not measured' : change(period, p.totalUsd, p.priorTotalUsd, pace)} | ${p.routeCount} |`),
  ].join('\n'));

  // Advice person by person, for the biggest spenders.
  const flagged = (r: SpendReview) => (r.scheduledTasks ?? []).filter(t => t.cheaperFamilies.length && t.costlyModel);
  const withAdvice = reviews.filter(r => r.work.some(w => w.routes.length) || flagged(r).length);
  if (withAdvice.length) {
    out.push('#### Better routes for the biggest spenders');
    out.push(withAdvice.map(r => {
      const lines = r.work.filter(w => w.routes.length).map(w => `  - ${w.label} (${pct(w.share)} of their spend, ${usd(w.spendUsd)}): ${w.routes.map(routeSentence).join('; ')}.`);
      for (const t of flagged(r)) {
        lines.push(`  - Scheduled task ${t.name} (${t.runs} runs, ${usd(t.spendUsd)}): runs unattended with ${t.costlyShare >= 0.995 && t.mainModel === t.costlyModel ? `all of its cost on ${model(t.costlyModel!)}` : `${pct(t.costlyShare)} of its cost on pricier models, mainly ${model(t.costlyModel!)}`}; worth a trial on ${t.cheaperFamilies.join(' or ')}: check the results, which are not checked here.${t.cheaperFamilies.includes('Haiku') ? ` On Claude Haiku 5.5, ${LONG_PROMPTS_COST}.` : ''}`);
      }
      return `- **${r.displayName}** (${usd(r.totals.totalUsd)})\n${lines.join('\n')}`;
    }).join('\n'));
  }

  // Totals across everyone reviewed.
  const all = reviews.flatMap(r => r.work.flatMap(w => w.routes.map(x => ({ person: r.displayName, x }))));
  const saves = all.filter(a => a.x.kind === 'model' && a.x.direction === 'save');
  const trials = all.filter(a => a.x.kind === 'model' && a.x.direction === 'trial');
  const sum = (xs: typeof all) => xs.reduce((t, a) => t + (a.x.kind === 'model' ? a.x.estSavingUsd ?? 0 : 0), 0);
  if (saves.length || trials.length) {
    const lines = [];
    if (saves.length) lines.push(`Proven cheaper models: ${new Set(saves.map(a => a.person)).size} of these people, about **${usd(sum(saves))}** in the month at list price (estimate).`);
    if (trials.length) lines.push(`Untested trials: ${new Set(trials.map(a => a.person)).size} of these people, up to about ${usd(sum(trials))} if the cheaper model does the job (estimate, untested here).`);
    out.push(lines.map(l => `- ${l}`).join('\n'));
  }

  // One board per vendor, Claude's then OpenAI's; a board with nobody ranked is left out.
  const topTier = input.topTier ?? topTierName(null, null);
  for (const board of boards) {
    const name = BOARD_NAME[board.vendor];
    if (!board.rows.length) {
      if (input.priorBoardsFailed) out.push(`Nobody is ranked on ${name} work in ${monthName(period)} yet, and last month could not be read to show instead.`);
      continue;
    }
    out.push(`#### Most efficient on ${name} in ${monthName(board.period)}`);
    if (board.period !== period) out.push(`Showing ${monthName(board.period)}: nobody has ${EFFICIENCY_MIN_SESSIONS} sessions of ${name} work in ${monthName(period)} yet, which the comparison needs to be fair.`);
    out.push(`Scored on ${BOARD_WORK[board.vendor]} work only. Each session's cost against colleagues' typical session for the same kind of work, and the middle of those comparisons for each person; ranked only when their share of ${topTier} work is no more than 10 points below colleagues'.`);
    out.push([`| | Person | Department | Cost vs colleagues | Sessions | ${topTier} (vs colleagues) |`, '|---|---|---|---|---|---|',
      ...board.rows.map((e, i) => `| ${i + 1} | ${e.displayName} | ${e.department ?? 'no department'} | ${gapPct(e.vsColleagues)} below | ${e.sessions} | ${pct(e.deepRate)} vs ${pct(e.peerDeepRate)} |`),
    ].join('\n'));
  }

  // Anthropic limits (current month, admin key with read:spend_limits).
  if (input.limits && input.limits.status === 'ok') {
    const { members, requests } = indexByEmail(input.limits);
    const rows = [...members.values()].map(m => ({ m, row: primaryRow(m) })).filter(x => x.row && x.row.limit !== null);
    const over = rows.filter(x => (shareUsed(x.row) ?? 0) >= 1);
    const near = rows.filter(x => { const v = shareUsed(x.row) ?? 0; return v >= NEAR_LIMIT_SHARE && v < 1; });
    out.push('#### Anthropic spend limits');
    out.push([
      `- Over their limit: ${over.length ? over.map(x => `${x.m.name ?? x.m.email} (${usd(x.row!.spend)} of ${usd(x.row!.limit!)})`).join(', ') : 'nobody'}.`,
      `- At ${Math.round(NEAR_LIMIT_SHARE * 100)}% or more: ${near.length ? near.map(x => `${x.m.name ?? x.m.email} (${pct(shareUsed(x.row))})`).join(', ') : 'nobody'}.`,
      `- Pending requests for more usage: ${requests.size ? [...requests.values()].map(r => r.name ?? r.email).join(', ') : 'none'}.`,
      '- Reported by Anthropic, covering every surface including Chat.',
    ].join('\n'));
  }
  return out.join('\n\n');
}

/** Build the section. Reads only. */
export async function buildSpendReviewSection(periodStart: string, periodEnd: string): Promise<string> {
  const period = monthOf(periodEnd);
  const colleagues = shareColleagues();
  const index = await buildSpendReviewIndex(period, undefined, colleagues);
  const top = [...index.people].filter(p => !p.unpricedOnly).sort((a, b) => b.totalUsd - a.totalUsd).slice(0, REPORT_PEOPLE);
  const reviews: SpendReview[] = [];
  for (const p of top) reviews.push(await buildSpendReview(p.userId, period, undefined, colleagues));
  const nowMs = Date.now();
  const isCurrent = period === currentPeriod(Math.floor(nowMs / 1000));
  const limits = isCurrent ? await getSpendLimits() : null;
  // As on the page: early in a month nobody has enough sessions to rank, so each
  // board shows last month's. Last month is built only when a shown board needs it.
  const connected = await getConnectedProducts().catch(() => null);
  const shown = chooseEfficiencyBoards({ period, index, prior: null, connected });
  let priorBoardsFailed = false;
  let prior: (SpendReviewIndex & { period: string }) | null = null;
  if (isCurrent && shown.some(b => b.rows.length === 0)) {
    const previous = await monthToCompare(period, Math.floor(nowMs / 1000));
    prior = previous ? await buildSpendReviewIndex(previous).catch(err => { logError('report: last month\'s spend review', err); priorBoardsFailed = true; return null; }) : null;
  }
  const boards = chooseEfficiencyBoards({ period, index, prior, connected });
  const office = await reportOfficeSpend(period);
  const topTier = topTierName(await getTierNames(), await getCodeTierNames());
  return renderSpendReviewSection({ period, periodStart, periodEnd, index, reviews, limits, pace: isCurrent ? monthElapsed(period, nowMs) : 1, boards, priorBoardsFailed, office, topTier })
    + await partMonthNote(period, Math.floor(nowMs / 1000));
}
