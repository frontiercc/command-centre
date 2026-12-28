// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The FinOps page's monthly report (app/api/finance/chargeback): the month's chargeback, its
// projection and insight, and the side panels (seats, the ChatGPT licence, Claude in Office).
import { openaiShown } from '@/lib/sources/openai-visibility';
import { getAllConfig } from '@/lib/config';
import { buildChargeback, type ChargebackReport, type ChargebackShared } from '@/lib/finance/chargeback';
import { monthToCompare, wholeMonths } from '@/lib/finance/months';
import { monthBounds } from '@/lib/finance/period';
import { officeSpendByUser, summariseOfficeSpend } from '@/lib/finance/office-spend';
import { buildFinopsProjection, monthShareElapsed } from '@/lib/finance/finops-projection';
import { buildInsightFacts, composeInsightNarrative, type InsightFacts } from '@/lib/finance/insights';
import { getSeatsSummary, getChatgptSeatsSummary } from '@/lib/finance/seats';
import { logError } from '@/lib/api/errors';
import { getEnterpriseCost, listedPeople } from '@/lib/finance/enterprise-cost';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';
import { chatLeftOut } from '@/lib/finance/chat-use';

/** The FinOps report for a 'YYYY-MM' month, the same for every viewer allowed in. */
export async function buildChargebackView(period: string) {
  const nowS = Math.floor(Date.now() / 1000);

  // --- Stage 1: this month's report and last month's, together ---
  // Both months share one set of lookups (rates, people, cost centres), read once.
  // Last month only feeds the insight and is best-effort: a failure there
  // (e.g. a bad prior period) must never 500 the whole report. A product that cannot be read this
  // month is left out and named (`missing`); last month is compared only when it is whole.
  const shared: ChargebackShared = {};
  let lastMonthFailed = false;
  const [current, prior] = await Promise.all([
    buildChargeback(period, nowS, shared, { allowMissing: true }),
    (async (): Promise<ChargebackReport | null> => {
      const previous = await monthToCompare(period, nowS);
      return previous ? buildChargeback(previous, nowS, shared) : null;
    })().catch(err => { logError('chargeback view: last month', err); lastMonthFailed = true; return null; }),
  ]);

  // Nothing is projected, compared or summed up in words from a total that is short of a product.
  const whole = !current.missing;
  const projection = !whole ? null : buildFinopsProjection(current.grandTotalUsd, current.monthToDate, nowS);
  // Claude's and OpenAI's month-end figures, each projected from its own
  // month-to-date spend by the same run rate (so they add up to `projection`).
  // Only with the Claude / OpenAI split, i.e. ChatGPT and Codex connected and shown.
  const projectionByVendor = projection && current.vendors
    ? {
        claudeUsd: buildFinopsProjection(current.vendors.claudeUsd, current.monthToDate, nowS)!.projected,
        openaiUsd: buildFinopsProjection(current.vendors.openaiUsd, current.monthToDate, nowS)!.projected,
      }
    : null;

  // Insight is fully deterministic — computed facts + a templated prose summary,
  // NO LLM call (keeps the page fast; no synchronous Claude round-trip). Best-effort.
  let insight: { facts: InsightFacts; narrative: string | null } | null;
  if (!whole) insight = null;
  else try {
    const facts = buildInsightFacts(current, prior, projection, monthShareElapsed(nowS));
    insight = { facts, narrative: composeInsightNarrative(facts) };
  } catch {
    insight = { facts: buildInsightFacts(current, null, null), narrative: null };
  }

  // --- Stage 2: the side panels, together ---
  // Additive, never-throwing: a seats-computation failure must never break
  // the chargeback report. Never touches grandTotalUsd/buildChargeback/close
  // snapshots — computed here, not in lib/finance/chargeback.ts.
  // Parts that failed to build: their panels say they couldn't load, never vanish.
  //
  // The ChatGPT licence: OpenAI charges it per seat, apart from usage, so it
  // sits beside the usage figures and is never added to grandTotalUsd.
  //
  // Claude in Office: an estimate from tokens (Office sends no cost), shown
  // beside the surfaces and never part of grandTotalUsd, a cost centre, a
  // closed-period snapshot or the CSV. Computed here, like seats. Additive,
  // never-throwing; every app listed (at zero before Office activity arrives),
  // so the panel always shows. Admin → Work Pulse "Show Claude in Office" off hides the panel.
  const { start, end } = monthBounds(period);
  // An old closed month's rows are gone, so there is no Office estimate to show beside its frozen total.
  const officeShown = (await getAllConfig()).claudeInOfficeShown !== 'false' && (await wholeMonths(nowS)).includes(period);
  const FAILED = Symbol('failed');
  // Anthropic's reported cost (Analytics or Admin API key): by product and by person, shown as
  // reported and never added to grandTotalUsd. Kept with the rest of this view for a few minutes,
  // so page loads stay inside Anthropic's 60 requests a minute.
  const [seatsResult, chatgptSeatsResult, officeResult, anthropicResult] = await Promise.all([
    getSeatsSummary(nowS).catch(() => FAILED),
    openaiShown().then(shown => (shown ? getChatgptSeatsSummary(nowS).catch(() => FAILED) : null)),
    officeShown
      ? officeSpendByUser(start, end).then(rows => summariseOfficeSpend(rows, { allApps: true })).catch(() => FAILED)
      : null,
    getEnterpriseCost(period).then(async r => ({
      source: r.source,
      byProduct: r.data?.byProduct ?? [],
      // Never kept or saved with the rest of the view: people excluded from monitoring.
      ...listedPeople(r.data?.byPerson ?? [], await loadExcludedEmails()),
    })).catch(() => FAILED),
  ]);
  // Listed in the same order as the panels: seats, the ChatGPT licence (also 'seats'), Office.
  const failed: string[] = [];
  if (!whole) failed.push('spend');
  if (lastMonthFailed) failed.push('lastMonth');
  if (seatsResult === FAILED) failed.push('seats');
  if (chatgptSeatsResult === FAILED) failed.push('seats');
  if (officeResult === FAILED) failed.push('office');
  if (anthropicResult === FAILED) failed.push('anthropic');
  const seats = seatsResult === FAILED ? null : seatsResult;
  const chatgptSeats = chatgptSeatsResult === FAILED ? null : chatgptSeatsResult;
  const office = officeResult === FAILED ? null : officeResult;
  const anthropicCost = anthropicResult === FAILED ? null : anthropicResult as Exclude<typeof anthropicResult, symbol>;

  // Claude Chat was used and nothing here gives its spend: "Where it goes" says so.
  const chatNotIncluded = await chatLeftOut(start, end, anthropicResult === FAILED ? [] : (anthropicResult as { byProduct: Array<{ product: string }> }).byProduct)
    .catch(err => { logError('chargeback view: Claude Chat', err); failed.push('chat'); return false; });

  return { ...current, projection, projectionByVendor, insight, seats, chatgptSeats, office, anthropicCost, chatNotIncluded, failed };
}
