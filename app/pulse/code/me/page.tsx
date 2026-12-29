// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import WaysPanels from '@/components/pulse/code/WaysPanels';
import CodeStatStrip, { type CodeMetricsRow, formatTokens, formatCurrency } from '@/components/pulse/code/CodeStatStrip';
import CodeProductivityStrip from '@/components/pulse/code/CodeProductivityStrip';
import ModelMixBar, { type ModelMixItem } from '@/components/pulse/code/ModelMixBar';
import { DepthPanel, ByHandPanel, type ByHand, type Who } from '@/components/pulse/MyPulsePanels';
import {
  CodeWorkPanel, CodeBestWork, CodeWorkMix,
  type CodePeriodWork, type CodeWorkMixRow, type BestSession,
} from '@/components/pulse/code/CodePulsePanels';
import type { PulsePeriod } from '@/lib/pulse/period-shape';
import type { TierNames } from '@/lib/pulse/tier-names';
import Sparkline from '@/components/pulse/Sparkline';
import PriorPeriodBadge, { priorPeriodChange } from '@/components/pulse/code/PriorPeriodBadge';
import { PageBody, Toolbar, Panel, Tag, Empty, Muted, Notice, B, LOAD_FAILED } from '@/components/precision/ui';
import { useVendor, useOpenAiOnly, VendorSwitch } from '@/components/shared/VendorSwitch';
import ReplyOutcomesPanel from '@/components/pulse/ReplyOutcomesPanel';
import { useFigures } from '@/components/shared/useFigures';
import { DEVELOPER_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';
import { UNLINKED_TITLE } from '@/lib/pulse/unlinked';

interface SessionRow {
  session_id: string;
  repo: string | null;
  git_branch: string | null;
  first_at: number;
  /** Measured active time in seconds; null when not measured. */
  active_secs?: number | string | null;
  last_at: number;
  user_msg_count: number;
  assistant_turns: number;
  tool_use_count: number;
  input_tokens: number;
  output_tokens: number;
  spend_usd: number | null;
  source: string;
}

interface WeeklyPoint {
  weekStart: number;
  value: number | null;
  partial: boolean;
}

interface WeeklyTrend {
  series: WeeklyPoint[];
  delta: { current: number | null; prior: number | null; pct: number | null };
}

interface MeData {
  periodWork?: CodePeriodWork | null;
  tierWeeks?: Array<{ weekStart: number; t1: number; t2: number; t3: number }>;
  tierGrid?: Array<{ weekStart: number; t1: number; t2: number; t3: number }>;
  tierNames?: TierNames | null;
  workMix?: CodeWorkMixRow[];
  bestSession?: BestSession | null;
  vendor?: Vendor;
  codexPresent?: boolean;
  metricsSplit?: { claude: CodeMetricsRow | null; openai: CodeMetricsRow | null } | null;
  humanTime?: ByHand | null;
  canSeeSpendReview?: boolean;
  userId: string | null;
  metrics: CodeMetricsRow | null;
  /** The 30 days before the headline window; null when nothing happened in them. */
  priorMetrics?: { active_time_user_s: number; active_time_cli_s: number; lines_added: number } | null;
  trends: { engagedTime: WeeklyTrend; codeOutput: WeeklyTrend } | null;
  sessions: SessionRow[];
  modelMix: ModelMixItem[];
  journeyGrid: Array<{ week: number; tier: number; count: number; provisionalCount?: number }>;
  githubRepos: { count30d: number; names30d: string[] } | null;
}

/** Engaged time as the strip counts it: the person's time plus Claude working. */
const engagedSecs = (m: { active_time_user_s?: number; active_time_cli_s?: number } | null | undefined) =>
  (m ? (m.active_time_user_s ?? 0) + (m.active_time_cli_s ?? 0) : null);

/** `change`: the last 30 days on the 30 days before, as a fraction (null: nothing to compare with). */
function TrendCard({ label, trend, change }: { label: string; trend?: WeeklyTrend; change: number | null }) {
  if (!trend) return null;
  return (
    <Panel title={label} subtitle="8 weeks" right={<Tag tone="measured">Measured</Tag>}>
      <div className="flex flex-col gap-2">
        <Sparkline
          data={trend.series.map(p => p.value)}
          partialLast={trend.series[trend.series.length - 1]?.partial ?? false}
          label={label}
        />
        <div className="flex items-center gap-2 flex-wrap text-[13px] text-[#8F8F8F]">
          <span>Week to date shown hollow</span>
          <span className="ml-auto"><PriorPeriodBadge pct={change} /></span>
        </div>
      </div>
    </Panel>
  );
}

/**
 * How long a session was worked on: its measured active time (gaps of 30 minutes or less), never
 * the time it stayed open. With no active time measured, the dates it spanned.
 */
function sessionLength(s: { first_at: number; last_at: number; active_secs?: number | string | null }): string {
  if (s.active_secs !== null && s.active_secs !== undefined) {
    const mins = Math.round(Number(s.active_secs) / 60);
    if (mins < 1) return 'under 1m active';
    if (mins < 60) return `${mins}m active`;
    return `${Math.floor(mins / 60).toLocaleString('en-GB')}h ${mins % 60}m active`;
  }
  const a = formatDate(s.first_at), b = formatDate(s.last_at);
  return a === b ? a : `${a} to ${b}`;
}

function formatDate(epoch: number): string {
  return new Date(epoch * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function RecentSessions({ sessions }: { sessions: SessionRow[] }) {
  return (
    <Panel title="Recent sessions" flush>
      {sessions.length === 0 ? (
        <div className="p-4"><Muted>No sessions rolled up yet. Check back after the next hourly cycle.</Muted></div>
      ) : (
        <ul className="m-0 p-0 list-none">
          {sessions.slice(0, 10).map(s => (
            <li key={s.session_id} className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-[#F2F2F2] first:border-t-0">
              <div className="min-w-0">
                <span className="block truncate text-[14px] font-medium text-[#0A0A0A]">
                  {s.repo ?? formatDate(s.last_at)}
                  {s.repo && s.git_branch && s.git_branch !== 'HEAD' && (
                    <span className="text-[#8F8F8F] font-normal"> · {s.git_branch}</span>
                  )}
                </span>
                <span className="block text-[13px] text-[#8F8F8F] tabular-nums">
                  {s.repo ? `${formatDate(s.last_at)} · ` : ''}{sessionLength(s)} · {s.user_msg_count.toLocaleString('en-GB')} prompt{s.user_msg_count === 1 ? '' : 's'} · {s.tool_use_count.toLocaleString('en-GB')} action{s.tool_use_count === 1 ? '' : 's'}
                </span>
              </div>
              <div className="shrink-0 text-right flex flex-col items-end gap-0.5">
                <span className="text-[14px] font-medium text-[#0A0A0A] tabular-nums">
                  {s.spend_usd === null ? (s.input_tokens + s.output_tokens === 0 ? 'not measured' : 'not priced') : formatCurrency(s.spend_usd)}
                </span>
                <span className="text-[13px] text-[#8F8F8F] tabular-nums">
                  {s.spend_usd === null && s.input_tokens + s.output_tokens === 0
                    ? 'not measured'
                    : `${formatTokens(s.input_tokens + s.output_tokens)} tokens`}
                </span>
                {s.source === 'codex' && <Tag>Codex</Tag>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function MyCodePulseContent() {
  const searchParams = useSearchParams();
  // Admin/manager drill-down from the Users table; others get their own data
  const viewUserId = searchParams.get('userId');
  // Display name passed from the Users table link so the title reads as a name, not a hash
  const viewName = searchParams.get('name');

  const [data, setData] = useState<MeData | null>(null);
  // One period for the page, as on Work Pulse.
  const [period, setPeriod] = useState<PulsePeriod>('quarter');
  const [vendor, setVendor, vendorReady] = useVendor();
  const openaiOnly = useOpenAiOnly();
  // Whether the figures held are this person's in this view.
  const chosen = `${vendor}|${viewUserId ?? ''}`;
  const [state, begin] = useFigures(chosen);
  // The view: Codex's own when it is the only coding tool connected.
  const codexView = !!data?.codexPresent || openaiOnly;

  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    const request = begin(chosen);
    const qs = new URLSearchParams({ vendor });
    if (viewUserId) qs.set('userId', viewUserId);
    fetch(`/api/pulse/code/me?${qs.toString()}&period=${period}`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => { if (request.current()) { setData(d); request.ready(); } })
      .catch(() => { if (request.current()) request.failed(); });
  }, [viewUserId, vendor, vendorReady, period, chosen, begin]);

  if (!data && state === 'loading') return <LoadingSpinner />;

  const who: Who = { you: !viewUserId, name: viewName || 'This person' };
  const loadFailed = <Notice tone="error" title="Couldn’t load this page.">Try refreshing the page.</Notice>;

  return (
    <>
      <TopBar
        title={viewUserId ? `Developer Pulse: ${viewName || viewUserId}` : 'My Developer Pulse'}
        subtitle={openaiOnly
          ? (viewUserId ? 'Per-user Codex activity' : 'Your Codex activity, spend, and autonomy')
          : data?.codexPresent
            ? (viewUserId ? 'Per-user coding activity: Claude Code and Codex' : 'Your coding activity, spend, and autonomy: Claude Code and Codex')
            : (viewUserId ? 'Per-user Claude Code activity' : 'Your Claude Code activity, spend, and autonomy')}
      />
      <PageBody className="dash-compact">
        {!data ? (
          // A failed load is said as one, never shown as an unlinked account.
          loadFailed
        ) : state === 'ready' && !data.userId ? (
          <Empty title={UNLINKED_TITLE} />
        ) : (
          <>
            {(data.canSeeSpendReview || data.codexPresent) && (
              <Toolbar>
                <span className="flex flex-wrap items-center gap-3">
                  <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={data.codexPresent ?? false} labels={DEVELOPER_PULSE_VENDOR_LABELS} />
                  {state === 'ready' && data.canSeeSpendReview && data.userId && (
                    <Link href={`/finops/spend-review/${encodeURIComponent(data.userId)}`} className={B.link}>
                      {viewUserId ? 'Spend review' : 'Your spend review'}
                    </Link>
                  )}
                </span>
              </Toolbar>
            )}

            {/* Figures read for another view or person are never shown under this one's name. */}
            {state !== 'ready' ? (state === 'failed' ? loadFailed : <LoadingSpinner />) : (<>
            {/* 1. The coding work of the period */}
            {data.periodWork ? (
              <CodeWorkPanel
                w={data.periodWork}
                who={who}
                period={period}
                onPeriod={setPeriod}
                product={openaiOnly ? 'Codex' : data.codexPresent && vendor === 'all' ? 'Claude Code and Codex' : vendor === 'openai' ? 'Codex' : 'Claude Code'}
              />
            ) : <Panel title={who.you ? 'Your coding work' : `${who.name}'s coding work`}><Muted>{LOAD_FAILED}</Muted></Panel>}

            {/* 2. Best work this week */}
            <CodeBestWork s={data.bestSession ?? null} who={who} names={data.tierNames ?? undefined} />

            {/* 3. Is the work getting deeper? */}
            {(data.tierGrid?.length ?? 0) > 0 && (
              <DepthPanel
                weeks={data.tierWeeks ?? []}
                grid={data.tierGrid ?? []}
                end={Math.floor(Date.now() / 1000)}
                names={data.tierNames ?? undefined}
                title={`Is ${who.you ? 'your' : `${who.name}'s`} work getting deeper?`}
                subject={who.you ? 'you ran' : `${who.name} ran`}
                whose={who.you ? 'your' : `${who.name}'s`}
                unit="session"
              />
            )}

            {/* 4 and 5 */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <CodeWorkMix rows={data.workMix ?? []} who={who} names={data.tierNames ?? undefined} />
              <ByHandPanel h={data.humanTime} who={who} tool={openaiOnly || vendor === 'openai' ? 'Codex' : data.codexPresent && vendor === 'all' ? 'AI' : 'Claude Code'} />
            </div>

            {/* 6. The measured detail behind it */}
            <WaysPanels subject={{ kind: 'person', who, userId: viewUserId }} vendor={codexView ? vendor : 'claude'} />

            <CodeStatStrip metrics={data.metrics} githubRepos={data.githubRepos} view={codexView ? vendor : 'claude'} split={data.metricsSplit} />

            {openaiOnly ? null : data.codexPresent && vendor === 'openai'
              ? <Muted>Engaged time, lines of code, pull requests and edit acceptance come from Claude Code&apos;s own telemetry. Codex doesn&apos;t send them.</Muted>
              : <CodeProductivityStrip metrics={data.codexPresent && vendor === 'all' && data.metricsSplit?.claude && data.metrics
                  ? { ...data.metricsSplit.claude, commit_count: data.metrics.commit_count }
                  : data.metrics} />}

            {data.trends && !openaiOnly && !(data.codexPresent && vendor === 'openai') && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <TrendCard label="Engaged time" trend={data.trends.engagedTime} change={priorPeriodChange(engagedSecs(data.metrics), engagedSecs(data.priorMetrics))} />
                <TrendCard label="Code output" trend={data.trends.codeOutput} change={priorPeriodChange(data.metrics?.lines_added, data.priorMetrics?.lines_added)} />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <ModelMixBar items={data.modelMix} title="Your model mix" />
              <RecentSessions sessions={data.sessions} />
            </div>

            <ReplyOutcomesPanel surface="code" scope="me" userId={viewUserId} vendor={codexView ? vendor : 'claude'} />
            </>)}
          </>
        )}
      </PageBody>
    </>
  );
}

export default function MyCodePulsePage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <MyCodePulseContent />
    </Suspense>
  );
}
