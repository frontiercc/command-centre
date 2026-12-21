// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { WorkPulsePanel, type OrgSummary as PulseOrgSummary } from '@/components/pulse/PulseBand';
import { UseCasesNext, BiggerJobs, DeptRealWork, Produced, Products, NewWaysOfWorking } from '@/components/pulse/WorkPulseOverview';
import type { ByProductData } from '@/components/pulse/ByProductPanel';
import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import Link from 'next/link';
import CapabilityLog from '@/components/pulse/CapabilityLog';
import ReplyOutcomesPanel from '@/components/pulse/ReplyOutcomesPanel';
import GenerateBriefingButton from '@/components/pulse/GenerateBriefingButton';
import type { BandSegment, PersonDelegation } from '@/components/pulse/DelegationBands';
import type { ActNextItem, DeptProcessBoxItem } from '@/components/pulse/ActNextPanel';
import { PageBody, Toolbar, Panel, Tag, Muted, Notice, B, LOAD_FAILED } from '@/components/precision/ui';
import type { SessionOutputReport } from '@/components/pulse/SessionOutputCard';
import type { HumanTimeSummary } from '@/components/pulse/HumanTimeCard';
import { useVendor, useOpenAiOnly, VendorSwitch } from '@/components/shared/VendorSwitch';
import { WORK_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';

interface OrgSummarySlice {
  sessionOutput?: SessionOutputReport | null;
  byProduct?: ByProductData | null;
  humanTime?: HumanTimeSummary | null;
}

interface HeroFigures {
  weeklyActive: number;
  totalActive: number;
  meaningfulWorkPct: number | null;
  avgDds: number | null;
  avgOti: number | null;
  priorWeeklyActive: number;
  priorMeaningfulWorkPct: number | null;
  priorAvgDds: number | null;
  priorAvgOti: number | null;
}

interface CioData {
  vendor: Vendor;
  openaiPresent: boolean;
  adoptionHero: HeroFigures & { concentrationPct: number };
  /** The All view's headline figures, split into Claude and OpenAI. */
  heroSplit: { claude: HeroFigures; openai: HeroFigures } | null;
  signalCards: {
    oti: number | null; dds: number | null;
    psr: number | null; ors: number | null;
    orsBreadth?: number | null; orsOverlap?: number | null; orsPropagation?: number | null;
  };
  briefing: { body: string; suggestion: string | null; generated_at: number } | null;
  capabilityLog: Array<{
    id: number; title: string; body: string | null; tier: number | null;
    detected_at: number; confirmed_at: number | null;
    user_id: string; display_name: string | null; email: string; team_id: string | null; department: string | null;
    content_preview: string | null;
  }>;
  coworkCostUsd?: number;
  /** ChatGPT spend from OpenAI's cost records; null until one arrives. */
  chatgptCostUsd?: number | null;
  fileCategoryMix?: Array<{ category: string; count: number; share: number }>;
  weeklyVolume?: {
    series: Array<{ weekStart: number; eventCount: number; tier3Count: number; partial: boolean }>;
    delta: { current: number | null; prior: number | null; pct: number | null };
    tier3Delta: { current: number | null; prior: number | null; pct: number | null };
  };
  delegation?: {
    window: 13 | 26 | 52;
    org: { bands: BandSegment[]; bandsDataWeeks: number; weeks?: Array<{ weekStart: number; t1: number; t2: number; t3: number }> };
    departments: Array<{
      dept: string;
      sparkline: Array<number | null>;
      thenVsNow: PersonDelegation['thenVsNow'];
      dataWeeks: number;
    }>;
    building: Array<{ dept: string; dataWeeks: number }>;
  };
  actNext?: ActNextItem[];
  deptProcesses?: DeptProcessBoxItem[];
  /** Parts of the response that failed to build, so their panels say so. */
  failed?: string[];
  deptRealWork?: Array<{ dept: string; share: number; tasks: number }>;
  realWorkFloorPct?: number | null;
}

function formatDate(ts: number): string {
  return new Date(ts * 1000).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric',
  });
}

function briefingAge(ts: number): string {
  const days = Math.floor((Date.now() / 1000 - ts) / 86400);
  if (days === 0) return 'Generated today';
  if (days === 1) return 'Generated yesterday';
  return `Generated ${days} days ago`;
}

export default function CioPulsePage() {
  const [data, setData] = useState<CioData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [copied, setCopied] = useState(false);
  const [orgSummary, setOrgSummary] = useState<OrgSummarySlice | null>(null);
  const [orgFull, setOrgFull] = useState<PulseOrgSummary | null>(null);
  const [orgState, setOrgState] = useState<'loading' | 'failed' | 'ok'>('loading');
  const [delegationWeeks, setDelegationWeeks] = useState<13 | 26 | 52>(13);
  // The All / Claude / OpenAI switch, shared with the dashboard.
  const [vendor, setVendor, vendorReady] = useVendor();
  const openaiOnly = useOpenAiOnly();

  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    // After an action on the page (refreshKey moved), ask for fresh figures, not the kept ones.
    fetch(`/api/pulse/cio?weeks=${delegationWeeks}&vendor=${vendor}${refreshKey > 0 ? '&fresh=1' : ''}`)
      .then(r => {
        if (!r.ok) throw new Error("Couldn't load this page. Try again.");
        return r.json();
      })
      .then(setData)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [refreshKey, delegationWeeks, vendor, vendorReady]);

  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    setOrgState('loading');
    // After an action on the page (refreshKey moved), ask for fresh figures, not the kept ones.
    fetch(`/api/pulse/org-summary?vendor=${vendor}&window=quarter${refreshKey > 0 ? '&fresh=1' : ''}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => {
        // Failed: clear the last view's figures so they are never shown under this view's name.
        if (!d) { setOrgFull(null); setOrgSummary(null); setOrgState('failed'); return; }
        setOrgFull(d);
        setOrgSummary({ sessionOutput: d.sessionOutput ?? null, byProduct: d.byProduct ?? null, humanTime: d.humanTime ?? null });
        setOrgState('ok');
      })
      .catch(() => { setOrgFull(null); setOrgSummary(null); setOrgState('failed'); });
  }, [refreshKey, vendor, vendorReady]);

  // The signals panel counts active users in the last 30 days, the same as the Dashboard.
  const [orgMonth, setOrgMonth] = useState<PulseOrgSummary | null>(null);
  useEffect(() => {
    if (!vendorReady) return;
    fetch(`/api/pulse/org-summary?vendor=${vendor}${refreshKey > 0 ? '&fresh=1' : ''}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => setOrgMonth(d))
      .catch(() => setOrgMonth(null));
  }, [refreshKey, vendor, vendorReady]);


  if (loading) return (
    <>
      <TopBar title="Work Pulse: Executive View" subtitle="How deeply people are handing work to AI, what it produces, and where to act" />
      <LoadingSpinner />
    </>
  );

  if (error) return (
    <>
      <TopBar title="Work Pulse: Executive View" subtitle="How deeply people are handing work to AI, what it produces, and where to act" />
      <PageBody><Notice tone="error" title="Couldn’t load this page.">{error}</Notice></PageBody>
    </>
  );

  if (!data) return null;

  const product = vendor === 'openai' ? 'ChatGPT' : vendor === 'claude' || !data.openaiPresent ? 'Claude' : 'Claude and ChatGPT';
  const briefingText = data.briefing
    ? [data.briefing.body, data.briefing.suggestion ? `\nRecommendation: ${data.briefing.suggestion}` : ''].join('')
    : '';

  return (
    <>
      <TopBar title="Work Pulse" subtitle="How deeply people work with Claude, what it produces, and where to act" />
      <PageBody className="dash-compact">
        <Toolbar left="Each panel says its own period">
          <span className="flex flex-wrap items-center justify-end gap-3">
            <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={data.openaiPresent} labels={WORK_PULSE_VENDOR_LABELS} />
            <Link href="/admin/pulse" className={B.secondary}>Pulse settings</Link>
          </span>
        </Toolbar>
        {vendor !== 'all' && !openaiOnly && (
          <p className="m-0 -mt-2 text-[13px] text-[#8F8F8F]">
            Showing {WORK_PULSE_VENDOR_LABELS[vendor]} only{vendor === 'openai' ? ': ChatGPT Chat and ChatGPT Work' : ': Claude Chat, Claude Cowork and Claude in Office/Google'}.
          </p>
        )}

        {/* 1. What the signals are telling you */}
        {orgMonth
          ? <WorkPulsePanel data={orgMonth} product={product} title="What the signals are telling you" actions />
          : <Panel title="What the signals are telling you"><Muted>{orgState === 'failed' ? LOAD_FAILED : 'Loading…'}</Muted></Panel>}

        {/* 2. Use cases to act on next */}
        <UseCasesNext boxes={data.deptProcesses ?? []} items={data.actNext ?? []} failed={(data.failed ?? []).some(f => f === 'actNext' || f === 'deptProcesses')} />

        {/* 3. Are people handing Claude bigger jobs? */}
        <BiggerJobs
          weeks={data.delegation?.org.weeks ?? []}
          departments={data.delegation?.departments ?? []}
          product={product}
          window={delegationWeeks}
          onWindow={setDelegationWeeks}
          names={orgFull?.tierNames ?? undefined}
        />

        {/* 4 to 7 in two columns, each panel straight under the one above, so a
            tall panel leaves no gap beside a short one. Narrow screens keep the order 4, 5, 6, 7. */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
          <div className="flex flex-col gap-4 min-w-0">
            <DeptRealWork rows={data.deptRealWork ?? []} floorPct={data.realWorkFloorPct ?? null} names={orgFull?.tierNames ?? undefined} />
            <Produced output={orgSummary?.sessionOutput} human={orgSummary?.humanTime} loading={orgState === 'loading'} />
          </div>
          <div className="flex flex-col gap-4 min-w-0">
            <Products data={orgSummary?.byProduct} names={orgFull?.tierNames ?? undefined} loading={orgState === 'loading'} />
            <NewWaysOfWorking confirmedTotal={data.signalCards.psr} confirmedRecent={orgMonth?.dashboard?.capabilitiesRecent ?? 0} vendor={vendor} />
          </div>
        </div>

        {/* Did the AI's answers work first time, judged from what was asked next */}
        <ReplyOutcomesPanel surface="cowork" scope="org" vendor={data.openaiPresent || openaiOnly ? vendor : 'claude'} />

        {/* 8. Monthly briefing */}
        <Panel
          title="Monthly briefing"
          badge={<Tag tone="neutral">AI summary</Tag>}
          right={
            <>
              {data.briefing && (
                <span className="text-[13px] text-[#8F8F8F]">{briefingAge(data.briefing.generated_at)} · {formatDate(data.briefing.generated_at)}</span>
              )}
              {data.briefing && (
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(briefingText).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    });
                  }}
                  className={B.secondary}
                  title="Copy briefing to clipboard"
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
              <GenerateBriefingButton type="cio" onComplete={() => setRefreshKey(k => k + 1)} />
            </>
          }
        >
          {data.briefing ? (
            <div className="flex flex-col gap-3">
              <div className="lg:columns-2 lg:gap-8">
                {data.briefing.body.split('\n\n').filter(p => p.trim()).map((p, i) => (
                  <p key={i} className="m-0 mb-3 last:mb-0 text-[14px] text-[#333333] leading-6 break-inside-avoid-column">{p}</p>
                ))}
              </div>
              {data.briefing.suggestion && (
                <Notice tone="info" title="Recommendation.">{data.briefing.suggestion}</Notice>
              )}
            </div>
          ) : (
            <Muted>No briefing yet. Use Generate now, or wait for the scheduled run on the 1st of the month.</Muted>
          )}
        </Panel>

        {/* Every confirmed new way of working, one click away */}
        <details id="capability-log" className="group">
          <summary className="cursor-pointer list-none text-[13px] font-medium text-[#1F6F8B] hover:underline">All confirmed new ways of working</summary>
          <div className="mt-3"><CapabilityLog events={data.capabilityLog} names={orgFull?.tierNames} /></div>
        </details>
      </PageBody>
    </>
  );
}
