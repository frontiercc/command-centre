// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// FinOps: AI spend by cost centre for a month. Owns the month, loading and closing a period; the
// panels are in components/finance and components/finance/overview.
import { useCallback, useEffect, useMemo, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { SpendTrendCard, ProjectionCard, ConcentrationCard, type SpendTrend } from '@/components/finance/FinopsCharts';
import Leaderboard from '@/components/finance/Leaderboard';
import InsightCard from '@/components/finance/InsightCard';
import ModelEfficiencySection from '@/components/finance/ModelEfficiencySection';
import OfficeSpendPanel from '@/components/finance/OfficeSpendPanel';
import AnthropicCostPanel from '@/components/finance/AnthropicCostPanel';
import WhereItGoes from '@/components/finance/WhereItGoes';
import FinopsFold, { OpenFolds } from '@/components/finance/FinopsFold';
import CostCentrePanel from '@/components/finance/overview/CostCentrePanel';
import HeadlineFigures from '@/components/finance/overview/HeadlineFigures';
import MonthStatus from '@/components/finance/overview/MonthStatus';
import SeatsFold from '@/components/finance/overview/SeatsFold';
import WhereToSave from '@/components/finance/overview/WhereToSave';
import { buildDataQualityNotes, hasTokens, surfaceTokensTitle, tokenCounts } from '@/components/finance/overview/helpers';
import type { ChargebackReport } from '@/components/finance/overview/types';
import { PageBody, Toolbar, Panel, B, Notice, Empty, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { useOpenAiOnly } from '@/components/shared/VendorSwitch';
import { useAskPageNote } from '@/components/ask/useAskAvailable';
import { monthOption, monthOptions as monthOptionsFor, thisMonth } from '@/lib/finance/month-options';
import { peopleWhoCouldSave } from '@/lib/finance/spend-review-format';
import { monthLabel } from '@/lib/finance/period';
import { pageRole } from '@/lib/auth/nav-catalogue';
import { sharedGet } from '@/components/shared/shared-get';

/** Shown when the server refuses the role, which is not a load failure. */
const FORBIDDEN = 'FinOps is for admins and managers.';

export default function CostChargebackPage() {
  const [period, setPeriod] = useState(thisMonth);
  useAskPageNote('finops', `FinOps shows the calendar month ${period}.`);
  // The seats line is a renewal-negotiation number that only makes sense read
  // against "the last 30 days" as of now, not a past period.
  const isCurrentMonth = period === thisMonth();
  const [report, setReport] = useState<ChargebackReport | null>(null);
  const monthOptions = monthOptionsFor(report?.months, period);
  // An old closed month has its frozen figures only: Spend Review and Model efficiency read rows retention has deleted.
  const wholeMonth = report?.spendReviewMonths?.includes(period) ?? true;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notEnabled, setNotEnabled] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [trend, setTrend] = useState<SpendTrend | null | 'failed'>(null);
  const [openCentres, setOpenCentres] = useState<Set<string>>(() => new Set());
  const [allCentreRows, setAllCentreRows] = useState(false);
  // Which folded sections are open: held here, so they stay open while another month loads.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFold = useCallback((title: string) => setOpenFolds(prev => {
    const next = new Set(prev);
    if (!next.delete(title)) next.add(title);
    return next;
  }), []);
  const folds = useMemo(() => ({ open: openFolds, toggle: toggleFold }), [openFolds, toggleFold]);
  // Where to save: people who could spend less this month, from Spend Review; null while loading or when Spend Review is off or not this role's; 'failed' on an error.
  const [couldSave, setCouldSave] = useState<number | null | 'failed'>(null);
  // Only OpenAI connected: no Claude tiles, columns or notes.
  const openaiOnly = useOpenAiOnly();

  // FinOps is for admins and managers. Wait for the role before asking for any figures, so
  // other roles see why rather than a page of refused requests. If the check itself fails,
  // ask anyway and let the server decide.
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => {
    sharedGet('/api/admin/session').then(r => r.json())
      .then(d => {
        const role = d.authenticated ? pageRole(d.user, 'finops.overview') : undefined;
        if (role === 'admin') setIsAdmin(true);
        setAllowed(role === 'admin' || role === 'manager');
      })
      .catch(() => setAllowed(true));
  }, []);

  useEffect(() => {
    if (allowed !== true) return;
    fetch('/api/finance/trend?months=12')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setTrend)
      .catch(() => setTrend('failed'));
  }, [allowed]);

  useEffect(() => {
    if (allowed === null) return;
    if (!allowed) { setError(FORBIDDEN); setLoading(false); return; }
    // A month picked while another is loading: only the last one's answer is shown.
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotEnabled(false);
    fetch(`/api/finance/chargeback?period=${period}`)
      .then(r => {
        if (r.status === 404) { if (!cancelled) setNotEnabled(true); throw new Error('not enabled'); }
        if (r.status === 403) throw new Error(FORBIDDEN);
        if (!r.ok) throw new Error("Couldn't load this page. Try again.");
        return r.json();
      })
      .then(d => { if (!cancelled) setReport(d); })
      .catch(e => { if (!cancelled && e.message !== 'not enabled') setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [period, refreshKey, allowed]);

  // Where to save: Spend Review's count for the same month. Any failure (off,
  // not allowed for this role, not built) hides the panel.
  useEffect(() => {
    if (allowed !== true) return;
    let cancelled = false;
    setCouldSave(null);
    fetch(`/api/finance/spend-review?period=${encodeURIComponent(period)}`)
      .then(r => {
        // Off (404) or not this role's (403): no panel. Any other failure: the panel says so.
        if (r.status === 404 || r.status === 403) return null;
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then(d => {
        if (cancelled || d === null) return;
        setCouldSave(Array.isArray(d?.people) ? peopleWhoCouldSave(d.people) : 'failed');
      })
      .catch(() => { if (!cancelled) setCouldSave('failed'); });
    return () => { cancelled = true; };
  }, [period, allowed]);

  const handleClose = async () => {
    if (!window.confirm(`Close ${monthLabel(period)}? Its figures are fixed as they are now: records that arrive later, for its last day included, will not be added. A closed month cannot be reopened.`)) return;
    setCloseError(null);
    try {
      const res = await fetch('/api/finance/chargeback/close', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ period }),
      });
      if (!res.ok) {
        const refused = res.status === 400 ? (await res.json().catch(() => null))?.error : null;
        const msg = refused ? `${refused}.` : res.status === 409 ? 'This period is already closed.' : res.status === 403 ? 'Only an admin can close a period.' : res.status === 503 ? "Some of this month's spend could not be read, so the month was not closed. Try again." : "Couldn't close the period. Try again.";
        setCloseError(msg); return;
      }
      setRefreshKey(k => k + 1);
    } catch { setCloseError('Close failed: network error.'); }
  };

  if (loading) return (
    <>
      <TopBar title="FinOps" subtitle="AI spend by cost centre, per month" />
      <LoadingSpinner />
    </>
  );

  if (notEnabled) return (
    <>
      <TopBar title="FinOps" subtitle="AI spend by cost centre, per month" />
      <PageBody>
        <Empty title="FinOps is not enabled on this instance">An admin can enable it in configuration.</Empty>
      </PageBody>
    </>
  );

  if (error) return (
    <>
      <TopBar title="FinOps" subtitle="AI spend by cost centre, per month" />
      <PageBody>
        {error === FORBIDDEN
          ? <Notice tone="info" title="Not available">{error}</Notice>
          : <Notice tone="error" title="Failed to load.">{error}</Notice>}
      </PageBody>
    </>
  );

  const monthPicker = (
    <label className="inline-flex items-center gap-1.5 text-[13px] text-[#666666]">
      Month
      <select
        value={period}
        onChange={e => setPeriod(e.target.value)}
        className={B.select}
      >
        {monthOptions.map(o => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </label>
  );

  if (!report) return null;

  const isEmpty = report.grandTotalUsd === 0 && report.costCentres.length === 0 && report.unallocated.users.length === 0;
  const dataQualityNotes = buildDataQualityNotes(report);
  const warningNotes = buildDataQualityNotes(report, false);
  const centreKeys = [
    ...report.costCentres.map(c => `centre:${c.name}`),
    ...(report.unallocated.users.length > 0 ? ['unallocated'] : []),
  ];
  const openai = report.vendors !== undefined;
  const claudeShown = !openai || !openaiOnly;
  const basisTag = !openai
    ? 'Code: measured tokens at list price (estimate) · Cowork as reported'
    : openaiOnly
      ? "ChatGPT and Codex at OpenAI's USD token rates"
      : "Claude Code: measured tokens at list price (estimate) · Claude Cowork as reported · ChatGPT and Codex at OpenAI's USD token rates";

  // A month short of a product is never exported or closed; the server refuses both too.
  const whole = !report.missing?.length;
  const exportButton = whole && (
    <a href={`/api/finance/chargeback/export?period=${encodeURIComponent(period)}`} className={B.secondary}>
      Export CSV
    </a>
  );
  // Only a month that has ended can be closed, and closing is for good.
  const closeButton = whole && !isCurrentMonth && report.status === 'open' && isAdmin && !isEmpty && (
    <button type="button" onClick={handleClose} className={B.primary}>
      Close period
    </button>
  );
  // Export and Close sit in the By cost centre header; with no table they stay in the toolbar.
  const centrePanelShown = !isEmpty && centreKeys.length > 0;

  const officeFailed = (report.failed ?? []).includes('office');
  const officeShown = !!report.office && report.office.byProduct.length > 0;
  const anthropicFailed = (report.failed ?? []).includes('anthropic');
  const monthName = monthOptions.find(o => o.value === period)?.label ?? monthOption(period).label;
  const pastMonth = isCurrentMonth ? undefined : monthName;
  // With no spend to charge back, the figures kept out of the totals are still shown where there are any.
  const officeAlone = officeFailed || report.office?.hasOffice === true;
  const anthropicAlone = anthropicFailed || (report.anthropicCost?.byProduct.length ?? 0) > 0;

  return (
    <OpenFolds.Provider value={folds}>
      <TopBar title="FinOps" subtitle="AI spend by cost centre, per month" />
      <PageBody>
        <Toolbar
          left={isAdmin ? <a href="/admin/cost-centres" className={B.link}>Manage cost centres</a> : undefined}
        >
          {monthPicker}
          {!centrePanelShown && exportButton}
          {!centrePanelShown && closeButton}
        </Toolbar>

        {closeError && !centrePanelShown && <Notice tone="error">{closeError}</Notice>}

        {isEmpty ? (
          <>
            {!whole
              ? <Notice tone="warn">{warningNotes[0]}</Notice>
              : <Empty title={officeAlone || anthropicAlone ? `No spend to charge back for ${monthName}.` : `No AI spend recorded for ${monthName}.`} />}
            {officeAlone && <OfficeSpendPanel data={officeFailed ? undefined : report.office} month={pastMonth} alone />}
            {anthropicAlone && <AnthropicCostPanel data={anthropicFailed ? null : report.anthropicCost} month={pastMonth} alone />}
          </>
        ) : (
          <>
            {/* 1. The answer: four figures */}
            <HeadlineFigures report={report} period={period} isAdmin={isAdmin} openai={openai} openaiOnly={openaiOnly} />

            {/* Status of the month and how spend is priced */}
            <MonthStatus report={report} openai={openai} openaiOnly={openaiOnly} claudeShown={claudeShown} />

            {warningNotes.length > 0 && (
              <Notice tone="warn">
                {warningNotes.map((note, i) => (
                  <span key={i} className="block">{note}</span>
                ))}
              </Notice>
            )}

            {/* 2. Where it goes: one bar by product */}
            {report.surfaces && (
              <WhereItGoes
                surfaces={report.surfaces}
                missing={report.missing}
                openaiOnly={openaiOnly}
                chatNotIncluded={report.chatNotIncluded}
                right={
                  <>
                    {hasTokens(report.surfaces.total.tokens) && (
                      <span
                        className="text-[13px] text-[#8F8F8F] tabular-nums cursor-help"
                        title={surfaceTokensTitle(report.surfaces)}
                      >
                        {tokenCounts(report.surfaces.total.tokens)} {pastMonth ? `in ${pastMonth}` : 'this month'}
                      </span>
                    )}
                    {/* A long pricing note: wraps on narrow screens instead of widening the page. */}
                    <span className="text-[12px] leading-4 text-[#666666] border border-[#EAEAEA] rounded-[10px] px-2 py-0.5">{basisTag}</span>
                  </>
                }
              />
            )}

            {/* 3. Cost centres, Unallocated last */}
            {centrePanelShown ? (
              <>
                {closeError && <Notice tone="error">{closeError}</Notice>}
                <CostCentrePanel
                  report={report}
                  centreKeys={centreKeys}
                  openCentres={openCentres}
                  setOpenCentres={setOpenCentres}
                  allCentreRows={allCentreRows}
                  setAllCentreRows={setAllCentreRows}
                  openai={openai}
                  openaiOnly={openaiOnly}
                  exportButton={exportButton}
                  closeButton={closeButton}
                />
              </>
            ) : !isEmpty ? <Panel title="By cost centre"><Muted>No spend is set against a cost centre {pastMonth ? `in ${pastMonth}` : 'this month'}.</Muted></Panel> : null}

            {/* 4. Where to save: Spend Review's count, for the same month */}
            {wholeMonth && <WhereToSave people={couldSave} period={period} />}

            {/* 5. Detail, folded */}
            <FinopsFold title="Spend trend and month-end projection">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <SpendTrendCard trend={trend} openaiOnly={openaiOnly} />
                <ProjectionCard
                  monthToDate={report.monthToDate}
                  projection={report.projection ?? null}
                  byVendor={report.projectionByVendor ?? null}
                  openaiOnly={openaiOnly}
                />
              </div>
            </FinopsFold>

            {/* Self-gated on financeModelEfficiencyEnabled (route 404s when off: the section and its row hide). */}
            {wholeMonth && (
              <FinopsFold title="Model efficiency and cost drivers" hideWhenEmpty>
                <ModelEfficiencySection period={period} month={pastMonth} />
              </FinopsFold>
            )}

            {/* Claude in Office and Google: an estimate, never in the totals */}
            {officeShown ? (
              <FinopsFold title="Claude in Office and Google (estimate)">
                <OfficeSpendPanel data={report.office} month={pastMonth} />
              </FinopsFold>
            ) : officeFailed ? <FinopsFold title="Claude in Office and Google (estimate)"><Panel><Muted>{LOAD_FAILED}</Muted></Panel></FinopsFold> : null}

            {/* Anthropic's reported cost: by product and by person, never in the totals */}
            <FinopsFold title="Anthropic’s reported cost">
              <AnthropicCostPanel data={anthropicFailed ? null : report.anthropicCost ?? { source: 'none', byProduct: [], byPerson: [] }} month={pastMonth} />
            </FinopsFold>

            <FinopsFold id="cost" title={`${pastMonth ?? 'This month'} in cost and spend concentration`}>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
                <InsightCard insight={report.insight ?? null} dataQualityNotes={dataQualityNotes} month={pastMonth} />
                <ConcentrationCard costCentres={report.costCentres} grandTotalUsd={report.grandTotalUsd} openaiOnly={openaiOnly} month={pastMonth} />
              </div>
            </FinopsFold>

            <FinopsFold title="Top spenders">
              <Leaderboard leaderboard={report.leaderboard ?? []} period={period} month={pastMonth} openaiOnly={openaiOnly} spendReview={wholeMonth} />
            </FinopsFold>

            <SeatsFold report={report} isCurrentMonth={isCurrentMonth} openai={openai} claudeShown={claudeShown} />
          </>
        )}
      </PageBody>
    </OpenFolds.Provider>
  );
}
