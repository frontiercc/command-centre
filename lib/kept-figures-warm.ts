// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The views kept ready from start-up (lib/kept-figures.ts keepWarm): the organisation-wide pages
// every viewer allowed in sees the same way, so the first visit after a restart reads prepared
// figures instead of waiting. Views that differ by viewer (a person's own page, a department) are
// kept from their first visit on.
//
// Each key is worked out exactly as its route works it out (through visibleVendor, currentPeriod),
// so a prepared view is the one the page asks for.
import { getHardlyUsed } from '@/lib/pulse/hardly-used';
import { keepWarm, type WarmView } from '@/lib/kept-figures';
import { visibleVendor } from '@/lib/sources/openai-visibility';
import { getAllConfig } from '@/lib/config';
import { currentPeriod } from '@/lib/finance/period';
import { buildDashboard } from '@/lib/dashboard/build';
import { buildCodeOrgSummary } from '@/lib/pulse/code/org-summary';
import { buildWays } from '@/lib/pulse/code/ways';
import { buildOrgSummary, keepOrgSummary } from '@/lib/pulse/org-summary';
import { buildStickinessView } from '@/lib/pulse/stickiness';
import { buildUsersList } from '@/lib/pulse/users-list';
import { buildCodeUsersList } from '@/lib/pulse/code/users-list';
import { buildChargebackView } from '@/lib/finance/chargeback-view';
import { buildSpendTrend } from '@/lib/finance/trend';
import { buildModelEfficiency } from '@/lib/finance/model-efficiency';
import { loadWorkData } from '@/lib/pulse/cowork/work-groups';
import { getCoworkCoachingFigures } from '@/lib/pulse/cowork/coaching-figures';
import { getCoachingFigures } from '@/lib/pulse/code/coaching-figures';
import { governanceView } from '@/lib/usecases/governance';
import { buildSpendReviewIndex, type SpendReviewIndex, pageColleagues } from '@/lib/finance/spend-review';
import { SPEND_REVIEW_KEYS, keepIndex } from '@/lib/finance/spend-review-cache';

let registered = false;

/** The start-up views, in the order a first visitor is most likely to open them. */
export async function warmViews(): Promise<WarmView[]> {
  const views: WarmView[] = [];
  // The vendor views the switch can show: just one when ChatGPT and Codex are hidden.
  const vendors = [...new Set(await Promise.all(['all', 'claude', 'openai'].map(v => visibleVendor(v))))];
  for (const vendor of vendors) {
    views.push(
      { key: `dashboard:${vendor}`, build: () => buildDashboard(vendor) },
      { key: `stickiness:${vendor}`, build: () => buildStickinessView(vendor) },
      { key: `org-summary:${vendor}:30d`, build: () => buildOrgSummary(vendor, false), keep: v => keepOrgSummary(v as Awaited<ReturnType<typeof buildOrgSummary>>) },
      { key: `code-org-summary:${vendor}`, build: () => buildCodeOrgSummary(vendor) },
      { key: `code-ways:${vendor}`, build: () => buildWays({ vendor }) },
      { key: `pulse-users::${vendor}`, build: () => buildUsersList(undefined, vendor) },
      { key: `code-users::${vendor}`, build: () => buildCodeUsersList(null, vendor) },
    );
  }

  // So What, Team Coaching and the board pack share these, in the view they open on.
  const opening = await visibleVendor(null);
  views.push(
    { key: `so-what-data:${opening}`, build: () => loadWorkData(opening) },
    { key: `coaching-figures:${opening}`, build: () => getCoworkCoachingFigures(opening) },
    { key: `hardly-used:code:${opening}`, build: () => getHardlyUsed('code', opening) },
    { key: `code-coaching-figures:${opening}`, build: () => getCoachingFigures(opening) },
  );

  const config = await getAllConfig();
  if (config.useCasesEnabled === true) views.push(await governanceView(config));
  if (config.chargebackEnabled === true) {
    const period = currentPeriod(Math.floor(Date.now() / 1000));
    views.push(
      { key: `chargeback:${period}`, build: () => buildChargebackView(period), keep: v => (v as { failed: string[] }).failed.length === 0 },
      { key: 'finance-trend:12', build: () => buildSpendTrend(Math.floor(Date.now() / 1000), 12, { keepFinishedMonths: true }) },
    );
    if (config.financeModelEfficiencyEnabled) {
      for (const surface of ['code', 'cowork'] as const) {
        views.push({ key: `model-efficiency:${surface}:${period}`, build: () => buildModelEfficiency(surface, period, Math.floor(Date.now() / 1000)) });
      }
    }
  }
  if (config.chargebackEnabled === true) {
    // Last: the longest to build on a big hub. The key its page reads (lib/finance/spend-review-cache.ts).
    const nowS = Math.floor(Date.now() / 1000);
    const period = currentPeriod(nowS);
    views.push({ key: `${SPEND_REVIEW_KEYS}index:${period}`, build: () => buildSpendReviewIndex(period, nowS, pageColleagues), keep: v => keepIndex(v as SpendReviewIndex) });
  }
  return views;
}

/** Registers the start-up views once per process. */
export function registerWarmViews(): void {
  if (registered) return;
  registered = true;
  keepWarm(warmViews);
}
