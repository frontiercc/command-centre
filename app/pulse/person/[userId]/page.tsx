// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { deepShareOf, DeepWords, tierList, type TierNames } from '@/lib/pulse/tier-names';
import { useEffect, useState, type ReactNode } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import Sparkline from '@/components/pulse/Sparkline';
import { formatCurrency, formatTokens, formatDuration } from '@/components/pulse/code/CodeStatStrip';
import HumanTimeCard, { type HumanTimeSummary } from '@/components/pulse/HumanTimeCard';
import { PageBody, Toolbar, Panel, PanelFoot, SubHead, Figure, Tag, Notice, Muted, B, cx, type Tone } from '@/components/precision/ui';
import { sharedGet } from '@/components/shared/shared-get';

interface SeriesPoint { weekStart: number; value: number | null; partial: boolean }

interface Person360Data {
  userId: string;
  displayName: string | null;
  department: string | null;
  cowork: {
    tierCounts: { t1: number; t2: number; t3: number };
    tierNames: TierNames;
    produced: { produced: number; measured: number } | null;
  } | null;
  code: {
    spendUsd: number | null; sessions: number; commits: number; autonomy: number | null;
    engagedHours: number | null; linesAdded: number; editAcceptRate: number | null;
  } | null;
  chat: { messages7d: number } | null;
  /** Null when the viewer may not see this person's spend: no spend figure is sent. */
  combinedSpend: { codeUsd: number | null; coworkUsd: number; totalUsd: number | null; totalIsPartial?: boolean; chatgptUsd?: number | null; codeIncludesCodex?: boolean } | null;
  spendHidden?: boolean;
  weekly: { codeSpend: SeriesPoint[]; coworkEvents: SeriesPoint[] };
  humanTime?: { cowork: HumanTimeSummary | null; code: HumanTimeSummary | null } | null;
  canSeeSpendReview?: boolean;
}

/** Figures inside a flush panel, joined by hairlines (same grammar as Strip). */
function FigureGrid({ children, cols }: { children: ReactNode; cols: 2 | 3 | 4 }) {
  return (
    <div className={cx('grid grid-cols-1', cols === 4 ? 'sm:grid-cols-4' : cols === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2',
      '[&>*]:border-[#EAEAEA] [&>*+*]:border-t sm:[&>*+*]:border-t-0 sm:[&>*+*]:border-l')}>
      {children}
    </div>
  );
}

const SPEND_HIDDEN = 'Shown only to the person, admins and managers.';

const TIER_SWATCH = ['bg-[#CCD1DB]', 'bg-[#6BA3B8]', 'bg-[#1F6F8B]'];

function SparkBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-4 py-3 border-t border-[#EAEAEA]">
      <SubHead>{label}</SubHead>
      {children}
    </div>
  );
}

function fig(label: string, value: string, sub?: string, tone: Tone = 'neutral') {
  return <Figure label={label} value={value} sub={sub} tone={value === 'Not measured' || value === 'Not priced' ? 'neutral' : tone} />;
}

export default function Person360Page() {
  const params = useParams<{ userId: string }>();
  const userId = decodeURIComponent(params.userId);
  const router = useRouter();

  const [data, setData] = useState<Person360Data | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(d => {
        if (!d.authenticated) { router.replace('/audit'); return; }
        const role = d.user?.role ?? '';
        if (!['admin', 'manager', 'viewer', 'cowork', 'pulse', 'code'].includes(role)) {
          router.replace('/audit');
        }
      })
      .catch(() => router.replace('/audit'));
  }, [router]);

  useEffect(() => {
    if (!userId) return;
    fetch(`/api/pulse/person/${encodeURIComponent(userId)}`)
      .then(async r => {
        if (!r.ok) { const b = await r.json().catch(() => ({})); throw new Error(b.message || b.error || "Couldn't load this page. Try again."); }
        return r.json();
      })
      .then(setData)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [userId]);

  if (loading) return (
    <>
      <TopBar title="Person 360" subtitle="Cross-product view: Work Pulse, Developer Pulse, Chat" />
      <LoadingSpinner />
    </>
  );

  if (error) return (
    <>
      <TopBar title="Person 360" subtitle="Cross-product view: Work Pulse, Developer Pulse, Chat" />
      <PageBody>
        <Notice tone="error" title="Failed to load.">{error}</Notice>
      </PageBody>
    </>
  );

  if (!data) return null;

  const name = data.displayName ?? data.userId;
  const { combinedSpend, cowork, code, chat, weekly } = data;

  return (
    <>
      <TopBar title={`Person 360: ${name}`} subtitle={data.department ?? 'No department assigned'} />
      <PageBody>

        {/* Links */}
        <Toolbar>
          {data.canSeeSpendReview && (
            <Link href={`/finops/spend-review/${encodeURIComponent(data.userId)}`} className={B.link}>
              Spend review
            </Link>
          )}
          <Link href="/pulse/users" className={B.link}>
            ← Work Pulse users
          </Link>
          <Link href="/pulse/code/users" className={B.link}>
            ← Developer Pulse users
          </Link>
        </Toolbar>

        <HumanTimeCard summary={data.humanTime?.cowork} surface="cowork" scope="Personal" view="all" />
        <HumanTimeCard summary={data.humanTime?.code} surface="code" scope="Code" />

        {/* Combined AI Spend — measured, blue */}
        {combinedSpend === null ? (
          <Panel title="Combined AI spend" subtitle="Last 7 days">
            <Muted>{SPEND_HIDDEN}</Muted>
          </Panel>
        ) : (
        <Panel title="Combined AI spend" subtitle="Last 7 days" right={<Tag tone="judged">Partly estimated</Tag>} flush>
          <FigureGrid cols={combinedSpend.chatgptUsd != null ? 4 : 3}>
            {fig('Total', combinedSpend.totalUsd === null ? 'Not measured' : formatCurrency(combinedSpend.totalUsd))}
            {fig(combinedSpend.codeIncludesCodex ? 'Claude Code and Codex' : 'Code', combinedSpend.codeUsd === null ? (code ? 'Not priced' : 'Not measured') : formatCurrency(combinedSpend.codeUsd))}
            {fig('Claude Cowork', formatCurrency(combinedSpend.coworkUsd))}
            {combinedSpend.chatgptUsd != null && fig('ChatGPT', formatCurrency(combinedSpend.chatgptUsd))}
          </FigureGrid>
          <PanelFoot>
            {['Claude Code', ...(combinedSpend.codeIncludesCodex ? ['Codex'] : []), ...(combinedSpend.chatgptUsd != null ? ['ChatGPT'] : [])].join(', ').replace(/, ([^,]*)$/, ' and $1')} spend is estimated from tokens and model prices. Claude in Office and Google is not included.
          </PanelFoot>
          {combinedSpend.totalIsPartial && (
            <PanelFoot tone="warn">Excludes unpriced models, so the total is an underestimate.</PanelFoot>
          )}
        </Panel>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
          {/* Cowork column */}
          <Panel title="Work Pulse" right={cowork ? <Tag tone="judged">AI-judged</Tag> : undefined} flush={cowork !== null}>
            {cowork === null ? (
              <Muted>No Work Pulse data for this user yet.</Muted>
            ) : (
              <>
                <FigureGrid cols={2}>
                  {(() => {
                    const share = deepShareOf(cowork.tierCounts.t1, cowork.tierCounts.t2, cowork.tierCounts.t3);
                    const tasks = cowork.tierCounts.t1 + cowork.tierCounts.t2 + cowork.tierCounts.t3;
                    return fig(DeepWords(cowork.tierNames), share === null ? 'None judged' : `${Math.round(share * 100)}%`, `Of ${tasks.toLocaleString('en-GB')} tasks judged, last 7 days`, 'judged');
                  })()}
                  {fig('Produced something', cowork.produced === null ? 'Not measured' : `${Math.round((cowork.produced.produced / cowork.produced.measured) * 100)}%`,
                    cowork.produced === null ? 'No session could be read, last 30 days' : `${cowork.produced.produced} of ${cowork.produced.measured} sessions, last 30 days`, 'measured')}
                </FigureGrid>
                <div className="px-4 py-3 border-t border-[#EAEAEA]">
                  <SubHead>Tier mix, last 7 days</SubHead>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-[14px] tabular-nums">
                    {[cowork.tierCounts.t1, cowork.tierCounts.t2, cowork.tierCounts.t3].map((n, i) => (
                      <span key={i} className="flex items-center gap-1.5">
                        <span className={`w-2.5 h-2 rounded-full inline-block ${TIER_SWATCH[i]}`} />
                        <span className="font-semibold text-[#0A0A0A]">{n}</span>
                        <span className="text-[13px] text-[#8F8F8F]">{tierList(cowork.tierNames)[i]}</span>
                      </span>
                    ))}
                  </div>
                </div>
                <SparkBlock label="Classified prompts, Claude and ChatGPT, 8 weeks">
                  <Sparkline
                    data={weekly.coworkEvents.map(p => p.value)}
                    partialLast={weekly.coworkEvents.at(-1)?.partial ?? false}
                    label="Classified prompts, weekly"
                  />
                </SparkBlock>
              </>
            )}
          </Panel>

          {/* Code column */}
          <Panel title="Developer Pulse" right={code ? <Tag tone="measured">Measured</Tag> : undefined} flush={code !== null}>
            {code === null ? (
              <Muted>No coding activity for this user yet.</Muted>
            ) : (
              <>
                <FigureGrid cols={2}>
                  {data.spendHidden ? fig('Spend, 7 days', 'Hidden', SPEND_HIDDEN) : fig('Spend, 7 days', code.spendUsd === null ? 'Not priced' : formatCurrency(code.spendUsd), code.spendUsd === null ? 'Unpriced model' : undefined, 'measured')}
                  {fig('Sessions', String(code.sessions), `${code.commits} AI-assisted commits`)}
                </FigureGrid>
                <div className="border-t border-[#EAEAEA]">
                  <FigureGrid cols={2}>
                    {fig('Autonomy', code.autonomy == null ? 'Not measured' : `${code.autonomy.toFixed(1)}×`, 'Actions per instruction')}
                    {fig('Engaged time', code.engagedHours == null ? 'Not measured' : formatDuration(Math.round(code.engagedHours * 3600)), `${formatTokens(code.linesAdded)} lines added`)}
                  </FigureGrid>
                </div>
                {code.editAcceptRate !== null && (
                  <div className="border-t border-[#EAEAEA]">
                    {fig('Edit acceptance', `${Math.round(code.editAcceptRate * 100)}%`, 'Accepted vs total code-edit suggestions')}
                  </div>
                )}
                {!data.spendHidden && <SparkBlock label="Code spend, 8 weeks">
                  <Sparkline
                    data={weekly.codeSpend.map(p => p.value)}
                    partialLast={weekly.codeSpend.at(-1)?.partial ?? false}
                    label="Code spend, weekly"
                  />
                </SparkBlock>}
              </>
            )}
          </Panel>
        </div>

        {/* Chat */}
        <Panel title="Chat" subtitle="Claude Chat and ChatGPT Chat" flush>
          <Figure
            label="Messages, last 7 days"
            value={chat ? chat.messages7d : <span className="text-[15px] font-medium text-[#8F8F8F] tracking-normal">Not measured</span>}
          />
        </Panel>

      </PageBody>
    </>
  );
}
