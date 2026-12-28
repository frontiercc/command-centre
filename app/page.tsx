// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import StatCard from '@/components/dashboard/StatCard';
import PeopleByDay from '@/components/dashboard/PeopleByDay';
import StickinessCard from '@/components/dashboard/StickinessCard';
import DepartmentHeatmap from '@/components/dashboard/DepartmentHeatmap';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import AiBriefing from '@/components/dashboard/AiBriefing';
import { DataSourceIndicator } from '@/components/dashboard/DataSourceIndicator';
import Link from 'next/link';
import { PageBody, Toolbar, Strip, Panel, Tag, Notice, B, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { useVendor, VendorSwitch, formatSplit } from '@/components/shared/VendorSwitch';
import { figuresState } from '@/components/shared/figures-state';
import { PRODUCTS, dashboardProducts, type Vendor, type VendorSplit, type ProductCounts, type ProductId } from '@/lib/dashboard/vendor';
import PulseBand from '@/components/pulse/PulseBand';
import CodePulseBand from '@/components/pulse/code/CodePulseBand';
import { useCorePlatformGuard } from '@/components/shared/useCorePlatformGuard';
import GetStartedPanel from '@/components/dashboard/GetStartedPanel';
import { fetchConfigOnce } from '@/lib/client/config-once';

interface DashboardData {
  stats: {
    activeUsersThisWeek: number;
    activeUsersLastWeek: number;
    eventsLast24h: number;
    openAlertCount: number;
    alertsBySeverity: Record<string, number>;
    coworkSessions: number;
    chatPrompts: number;
    chatFlagged: number;
    coworkFlagged: number;
    codeEvents: number;
    codeFlagged: number;
    /** cowork is the Work box: Claude Cowork and ChatGPT Work. */
    avgSessionsPerWeek: { cowork: number; code: number; chat: number; codeAutomated?: number };
    otelConfigured: boolean;
  };
  vendor: Vendor;
  openaiPresent: boolean;
  products: {
    sessions: Record<'chat' | 'work' | 'code', VendorSplit>;
    flagged: Record<'chat' | 'work' | 'code', VendorSplit>;
    activeUsers: { claude: number; openai: number };
  };
  adoptionTrend: Array<{ date: string; products: ProductCounts }>;
  surfaceBreakdown: { chat: number; code: number; cowork: number };
  departmentBreakdown: Array<{
    department: string;
    user_count: number;
    active_users: number;
    products: ProductCounts;
  }>;
  topUsers: Array<{
    id: string;
    display_name: string | null;
    email: string;
    department: string | null;
    total_activity: number;
    products: ProductCounts;
  }>;
  /** Product ids the charts show, in display order. */
  productsShown: ProductId[];
  /** Claude in Office and Google shown: Claude Cowork reads "Claude Cowork and apps". */
  officeShown?: boolean;
  securityMetrics: {
    openAlerts: number;
    resolvedThisWeek: number;
    newThisWeek: number;
    severityCritical: number;
    severityHigh: number;
    severityMedium: number;
    severityLow: number;
    topCategory: string | null;
    topCategoryCount: number;
    topCategoryType: string | null;
  };
  coworkProjects: {
    activeCount: number;
    topProjects: Array<{ project_name: string; session_count: number; user_count: number }>;
  };
  dataSourceStatus: {
    coworkContent: boolean;
    otelCowork: boolean;
    complianceApi: boolean;
    analyticsApi: boolean;
    aiFeatures: boolean;
    openai?: boolean;
    mode: 'max' | 'enterprise';
  };
  licensedSeats: number | null;
  /** People a day per product, last 30 days, oldest first. */
  peopleByDay: Array<{ date: string; products: ProductCounts }>;
  /** Department adoption target, a percentage; null when switched off. */
  adoptionTargetPct: number | null;
}

function formatTimeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

function formatChange(current: number, previous: number): string {
  if (previous === 0) return current > 0 ? '\u2191 new' : '';
  const diff = current - previous;
  const pct = Math.round((diff / previous) * 100);
  if (pct > 0) return `\u2191 ${pct}% vs last week`;
  if (pct < 0) return `\u2193 ${Math.abs(pct)}% vs last week`;
  return 'no change';
}

/** Prompts flagged for personal data across the whole 4 weeks (lib/dashboard/queries.ts), not per week. */
function flaggedLine(n: number): string {
  return n > 0
    ? `${n.toLocaleString('en-GB')} ${n === 1 ? 'prompt' : 'prompts'} flagged for personal data in the 4 weeks`
    : 'no prompts flagged for personal data';
}

function formatAlertSeverity(bySeverity: Record<string, number>): string {
  const parts: string[] = [];
  if (bySeverity.critical) parts.push(`${bySeverity.critical} critical`);
  if (bySeverity.high) parts.push(`${bySeverity.high} high`);
  if (bySeverity.medium) parts.push(`${bySeverity.medium} medium`);
  if (bySeverity.low) parts.push(`${bySeverity.low} low`);
  return parts.join(', ') || 'none';
}

export default function DashboardPage() {
  useCorePlatformGuard();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [lastRefreshed, setLastRefreshed] = useState<Date>(new Date());
  const [refreshKey, setRefreshKey] = useState(0);
  const [briefingRefreshKey, setBriefingRefreshKey] = useState(0);
  const [, setTick] = useState(0);
  // Admin → Work Pulse on or off; 'failed' when the setting could not be read.
  const [pulseEnabled, setPulseEnabled] = useState<boolean | 'failed' | null>(null); // null until the settings say
  // The vendor switch, remembered per browser and shared with Work Pulse.
  const [vendor, setVendor, vendorReady] = useVendor();
  // The view `data` was read for, and the view that could not be read.
  const [loadedView, setLoadedView] = useState<Vendor | null>(null);
  const [failedView, setFailedView] = useState<Vendor | null>(null);

  // Manual Refresh click refreshes both dashboard data AND briefing
  const refreshDashboard = () => {
    setRefreshKey(k => k + 1);
    setBriefingRefreshKey(k => k + 1);
  };

  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    let current = true; // false once another view is chosen: its answer is not this one's
    setFailedView(null);
    // Refresh asks for figures built now, not the ones kept from the last background refresh.
    fetch(`/api/dashboard?vendor=${vendor}${refreshKey > 0 ? '&fresh=1' : ''}`)
      .then(r => {
        // A role without the dashboard is refused here and sent to its own
        // Pulse page by useCorePlatformGuard; that is not an error to log.
        if (r.status === 403) return null;
        if (!r.ok) throw new Error("Couldn't load this page. Try again.");
        return r.json();
      })
      .then(d => {
        if (current && d?.stats) { setData(d); setLoadedView(vendor); setLastRefreshed(new Date()); }
      })
      .catch(err => { console.error(err); if (current) setFailedView(vendor); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [refreshKey, vendor, vendorReady]);

  useEffect(() => {
    fetchConfigOnce()
      .then(d => d ? setPulseEnabled(!!d.pulseEnabled) : Promise.reject())
      .catch(() => setPulseEnabled('failed'));
  }, []);


  // Re-render timeago text every 30 seconds
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  if (loading) return (
    <>
      <TopBar title="Dashboard" subtitle="How AI is changing the work across your organisation" />
      <LoadingSpinner />
    </>
  );

  if (!data) return (
    <>
      <TopBar title="Dashboard" subtitle="How AI is changing the work across your organisation" />
      <PageBody>
        <Notice tone="error">Failed to load dashboard data.</Notice>
      </PageBody>
    </>
  );

  const { stats } = data;
  const figures = figuresState(vendor, loadedView, failedView);
  // The switch shows once OpenAI data exists (or while a narrowed view is chosen).
  const split = vendor === 'all' && data.openaiPresent;
  // The products the charts show, in display order.
  const shownProducts = dashboardProducts(PRODUCTS.filter(p => data.productsShown.includes(p.id)), data.officeShown !== false);
  const allProducts = vendor === 'all' ? '' : ' · all products';
  const seats = data.licensedSeats;
  const activeSub = seats == null
    ? 'this week'
    : vendor === 'openai'
      ? 'this week'
      : split
        ? `${data.products.activeUsers.claude} of ${seats} Claude seats`
        : `${stats.activeUsersThisWeek} of ${seats} seats`;

  return (
    <>
      <TopBar title="Dashboard" subtitle="How AI is changing the work across your organisation" />
      <PageBody className="dash-compact">
        {/* Last refreshed + data source status */}
        <Toolbar
          left={
            <span className="flex items-center gap-2">
              <span>Updated {formatTimeAgo(lastRefreshed)}</span>
              <button
                type="button"
                onClick={refreshDashboard}
                className={B.link}
                title="Refresh dashboard"
              >
                Refresh
              </button>
            </span>
          }
        >
          <span className="flex flex-wrap items-center justify-end gap-3">
            <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={data.openaiPresent} />
            <DataSourceIndicator status={data.dataSourceStatus} />
          </span>
        </Toolbar>

        {/* Setup steps for a new install (admins only; renders nothing otherwise) */}
        <GetStartedPanel />

        {/* AI intelligence briefing + recommendations: first thing on the page */}
        {!data.dataSourceStatus?.aiFeatures ? (
          <Panel title="Intelligence briefing" badge={<Tag tone="judged">AI summary</Tag>}>
            <PanelEmpty
              title="The briefing needs a Claude API key"
              description="Add one to get a briefing on what changed and what to do next."
              actionLabel="Go to Access & Keys"
              actionHref="/admin/security"
            />
          </Panel>
        ) : (
          <AiBriefing refreshKey={briefingRefreshKey} coversBoth={data.openaiPresent === true} />
        )}

        {/* Figures read for another view are never shown under this one's name. */}
        {figures !== 'ready' ? (
          figures === 'failed' ? <Panel><Muted>{LOAD_FAILED}</Muted></Panel> : <LoadingSpinner />
        ) : (<>
        {/* Headline figures */}
        <Strip cols={3}>
          <StatCard
            title="Active users"
            value={stats.activeUsersThisWeek}
            change={formatChange(stats.activeUsersThisWeek, stats.activeUsersLastWeek)}
            subtitle={activeSub}
            action={split ? formatSplit(data.products.activeUsers, 'ChatGPT and Codex') : undefined}
          />
          <StatCard
            title="Events ingested"
            value={stats.eventsLast24h}
            subtitle={`last 24 hours${allProducts}`}
          />
          <StatCard
            title="Open alerts"
            value={stats.openAlertCount}
            subtitle={`${formatAlertSeverity(stats.alertsBySeverity)}${allProducts}`}
          />
        </Strip>
        {/* Chat, Work and Code: in the All view each box splits into Claude and its own OpenAI product */}
        <Strip cols={3}>
          <StatCard
            title="Chat conversations"
            value={stats.avgSessionsPerWeek.chat}
            change="a week, last 4 weeks"
            subtitle={flaggedLine(stats.chatFlagged)}
            action={split ? formatSplit(data.products.sessions.chat, 'ChatGPT') : undefined}
          />
          <StatCard
            title="Work sessions"
            value={stats.avgSessionsPerWeek.cowork}
            change="a week, last 4 weeks"
            subtitle={flaggedLine(stats.coworkFlagged)}
            action={
              split ? formatSplit(data.products.sessions.work, 'ChatGPT')
                : !data.dataSourceStatus.otelCowork && vendor !== 'openai' ? (
                <span>Connect OpenTelemetry for Cowork visibility</span>
              ) : undefined
            }
          />
          <StatCard
            title="Code sessions"
            value={stats.avgSessionsPerWeek.code}
            change="a week, last 4 weeks"
            subtitle={stats.avgSessionsPerWeek.codeAutomated
              ? `${stats.avgSessionsPerWeek.codeAutomated.toLocaleString('en-GB')} of them started by scripts · ${flaggedLine(stats.codeFlagged)}`
              : flaggedLine(stats.codeFlagged)}
            action={split ? formatSplit(data.products.sessions.code, 'Codex') : undefined}
          />
        </Strip>

        {/* People a day over the last 30 days (2/3) + product stickiness (1/3) */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 min-w-0">
            <PeopleByDay
              days={data.peopleByDay}
              products={shownProducts}
              activeThisWeek={stats.activeUsersThisWeek}
              activeLastWeek={stats.activeUsersLastWeek}
              productNames={vendor === 'openai' ? 'ChatGPT or Codex' : vendor === 'claude' || !data.openaiPresent ? 'Claude' : 'Claude, ChatGPT or Codex'}
              split={split ? data.products.activeUsers : undefined}
            />
          </div>
          <StickinessCard vendor={vendor} openaiPresent={data.openaiPresent} officeShown={data.officeShown !== false} />
        </div>

        {/* Department adoption, full width */}
        <div>
          <div className="min-w-0">
            {data.departmentBreakdown.length === 0 ? (
              <Panel title="Department breakdown" className="h-full">
                <PanelEmpty
                  title="No department data"
                  description="Set user departments on the User Insights page to see department breakdowns."
                  actionLabel="Go to User Insights"
                  actionHref="/users"
                />
              </Panel>
            ) : (
              <DepartmentHeatmap data={data.departmentBreakdown} products={shownProducts} targetPct={data.adoptionTargetPct} productNames={vendor === 'openai' ? 'ChatGPT and Codex' : vendor === 'claude' || !data.openaiPresent ? 'Claude' : 'Claude and ChatGPT'} />
            )}
          </div>
        </div>

        </>)}

        {/* Work Pulse band with the Developer Pulse strip nested directly below its signal strip */}
        {pulseEnabled === true ? (
          <PulseBand vendor={vendor} showVendor={data.openaiPresent}>
            <CodePulseBand vendor={vendor} />
          </PulseBand>
        ) : pulseEnabled === 'failed' ? (
          <>
            <Panel title="Work Pulse"><Muted>{LOAD_FAILED}</Muted></Panel>
            <CodePulseBand vendor={vendor} />
          </>
        ) : pulseEnabled === false ? (
          <CodePulseBand vendor={vendor} />
        ) : null /* still finding out whether Work Pulse is on: placed once that is known, so it loads once */}
      </PageBody>
    </>
  );
}

/** Empty state inside a panel: no second border, a link onward. */
function PanelEmpty({ title, description, actionLabel, actionHref }: {
  title: string; description: string; actionLabel?: string; actionHref?: string;
}) {
  return (
    <div className="py-6 flex flex-col items-center text-center gap-1.5">
      <span className="text-[14px] font-medium text-[#0A0A0A]">{title}</span>
      <span className="text-[13px] text-[#8F8F8F] max-w-xs">{description}</span>
      {actionLabel && actionHref && (
        <Link href={actionHref} className="text-[13px] font-medium text-[#1F6F8B] hover:underline">{actionLabel}</Link>
      )}
    </div>
  );
}
