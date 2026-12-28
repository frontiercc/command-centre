// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useOpenAiOnly } from '@/components/shared/VendorSwitch';
import { CostDrivers } from '@/components/finance/ModelEfficiencySection';
import { MonthPicker, monthName, money, UpdatedLine } from '@/components/spend-review/shared';
import { PageBody, Toolbar, Panel, PanelFoot, Strip, Figure, B, Tag, Notice, Muted } from '@/components/precision/ui';
import { formatModelLabel } from '@/lib/pulse/code/model-label';
import OfficeSpendPanel from '@/components/finance/OfficeSpendPanel';
import { monthFromLink, monthOption } from '@/lib/finance/month-options';
import { useAskPageNote } from '@/components/ask/useAskAvailable';
import type { Surface, Review } from '@/components/finance/spend-review/types';
import { OpenAiContext, THIS_PERSON, TierNamesContext } from '@/components/finance/spend-review/names';
import { EARLY_MONTH_SESSIONS } from '@/components/finance/spend-review/early-month';
import { Fold } from '@/components/finance/spend-review/Fold';
import { AnthropicCard } from '@/components/finance/spend-review/AnthropicCard';
import { SpendFigure } from '@/components/finance/spend-review/SpendFigure';
import { routesBySaving, largestSaving, DoThis } from '@/components/finance/spend-review/DoThis';
import { WhereTheMoneyGoes } from '@/components/finance/spend-review/WhereTheMoneyGoes';
import { ScheduledTasks } from '@/components/finance/spend-review/ScheduledTasks';
import { SessionRow } from '@/components/finance/spend-review/SessionRow';

function SpendReviewContent() {
  const params = useParams<{ userId: string }>();
  const search = useSearchParams();
  const userId = decodeURIComponent(params.userId);
  const [period, setPeriod] = useState(() => monthFromLink(search.get('period')));
  useAskPageNote('spend-review-person', `This person's Spend Review shows the calendar month ${period}.`);
  const [answer, setData] = useState<Review | null>(null);
  // Only ever this person's figures for the month picked, never the last ones loaded.
  const data = answer?.period === period && answer.userId === userId ? answer : null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAllWork, setShowAllWork] = useState(false);
  // Held here, so these sections stay open while another month loads.
  const [driversOpen, setDriversOpen] = useState(false);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  const pickMonth = (p: string) => { setRefreshKey(0); setPeriod(p); };

  useEffect(() => {
    // A month picked while another is loading: only the last one's answer is shown.
    let cancelled = false;
    if (!refreshKey) { setLoading(true); setShowAllWork(false); }
    setError(null);
    fetch(`/api/finance/spend-review/${encodeURIComponent(userId)}?period=${period}${refreshKey ? '&refresh=1' : ''}`)
      .then(async r => {
        if (r.status === 403) throw new Error("You can see your own spend review. Other people's are for admins and managers.");
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Couldn't load this page. Try again.");
        return r.json();
      })
      .then(d => {
        if (cancelled) return;
        // A link to a month no longer offered opens this month instead.
        if (d.months && !d.months.includes(period)) { setRefreshKey(0); setPeriod(d.months[0]); return; }
        setData(d);
      })
      .catch(e => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) { setLoading(false); setRefreshing(false); } });
    return () => { cancelled = true; };
  }, [userId, period, refreshKey]);

  const name = (answer?.userId === userId ? answer.displayName : null) ?? 'Spend Review';
  const byEmail = !!data && data.displayName.includes('@');
  const firstName = data ? (byEmail ? THIS_PERSON : data.displayName.split(' ')[0]) : '';
  // Never a guessed pronoun: the person's first name, or "their" when only an email is known.
  const whose = byEmail ? 'their' : `${firstName}'s`;
  // Only OpenAI connected: no Claude figures.
  const openaiOnly = useOpenAiOnly();
  const openai = !!data?.openai;
  const claudeShown = !openai || !openaiOnly;
  const unmatched = data?.totals.chatgptUnmatchedUsd ?? 0;
  const hasChatgpt = !!data && data.work.some(w => w.surface === 'chatgpt');
  const products: { surface: Surface; usd: number }[] = data ? [
    ...(claudeShown ? [{ surface: 'cowork' as const, usd: data.totals.coworkUsd }, { surface: 'code' as const, usd: data.totals.codeUsd }] : []),
    ...(openai ? [{ surface: 'chatgpt' as const, usd: data.totals.chatgptUsd ?? 0 }, { surface: 'codex' as const, usd: data.totals.codexUsd ?? 0 }] : []),
  ] : [];
  const routes = data ? routesBySaving(data.work) : [];
  const bestSaving = largestSaving(routes);
  const when = data && !data.isCurrentMonth ? `in ${monthName(data.period)}` : 'this month';
  const pastMonth = data && !data.isCurrentMonth ? monthName(data.period) : undefined;

  return (
    <>
      <TopBar title={`Spend Review: ${name}`} subtitle={data?.department ?? undefined} />
      <OpenAiContext.Provider value={openai}>
      <TierNamesContext.Provider value={data?.tierNames ?? null}>
      <PageBody>
        <Toolbar
          left={
            <span className="flex gap-4">
              {(data?.canSeeIndex ?? data?.canSeePrompts) && <Link href="/finops/spend-review" className={B.link}>← Spend Review</Link>}
              <Link href={`/pulse/person/${encodeURIComponent(userId)}`} className={B.link}>Person 360 →</Link>
            </span>
          }
        >
          <UpdatedLine at={data?.updatedAt} refreshing={refreshing} onRefresh={() => { setRefreshing(true); setRefreshKey(k => k + 1); }} />
          <MonthPicker months={answer?.months} value={period} onChange={pickMonth} />
        </Toolbar>

        {loading && <LoadingSpinner />}
        {error && <Notice tone="error">{error}</Notice>}

        {!loading && data && (
          <>
            {!openaiOnly && (data.isCurrentMonth
              ? <AnthropicCard a={data.anthropic} nearShare={data.nearLimitShare} email={data.email} />
              : <Panel title="Anthropic spend limit"><Muted>Only for the current month.</Muted></Panel>)}

            <div className="flex flex-col gap-2">
              <Strip cols={3}>
                <SpendFigure data={data} products={products} />
                <Figure label="Sessions" value={String(data.totals.sessions)} />
                {bestSaving !== null ? (
                  <Figure
                    label={<span className="inline-flex items-center gap-2">Better route <Tag>Estimate</Tag></span>}
                    value={`≈ ${money(bestSaving)}`}
                    tone="judged"
                    sub={`less ${when}`}
                    title="The largest estimated saving at list price among the routes below, not a total"
                  />
                ) : routes.length > 0 ? (
                  <Figure label="Better route" value={`${routes.length} route${routes.length === 1 ? '' : 's'}`} sub="No saving estimated" />
                ) : (
                  <Figure label="Better route" value="None waiting" />
                )}
              </Strip>
              <Muted>
                {openaiOnly
                  ? <>ChatGPT and Codex spend from OpenAI&apos;s Compliance API, priced at OpenAI&apos;s USD token rates: the same figures as FinOps.</>
                  : openai
                  ? <>Measured by Command Centre: Claude from telemetry, ChatGPT and Codex from OpenAI&apos;s Compliance API priced at OpenAI&apos;s USD token rates, the same figures as FinOps. Claude Chat isn&apos;t included.</>
                  : <>Measured by Command Centre from telemetry, the same figures as FinOps. Chat isn&apos;t included.</>}
                {hasChatgpt && ' ChatGPT spend per conversation is an estimate: OpenAI reports cost per hour, so each hour\'s cost is shared evenly across the replies in that hour.'}
                {unmatched >= 0.005 && ` ${money(unmatched)} of ChatGPT spend came in hours with no reply on record, so it is in the total but in no conversation.`}
                {data.office && ' Claude in Office and Google is shown below as a separate estimate.'}
                {data.unpricedModels.length > 0 && ` Not priced, so left out: ${data.unpricedModels.map(m => (m === '(no model)' ? 'usage with no model named' : formatModelLabel(m).label)).join(', ')}.`}
              </Muted>
            </div>

            {data.isCurrentMonth && data.totals.sessions < EARLY_MONTH_SESSIONS && (
              <Notice
                tone="info"
                action={data.months?.[1] && (
                  <button type="button" onClick={() => pickMonth(data.months![1])} className={B.link}>
                    See {monthOption(data.months[1]).label}
                  </button>
                )}
              >
                {data.totals.sessions === 0 ? 'Nothing yet this month.' : `Only ${data.totals.sessions} session${data.totals.sessions === 1 ? '' : 's'} so far this month.`}
              </Notice>
            )}

            {data.totals.sessions === 0 ? (
              <>
                <div className="border border-dashed border-[#DADADA] bg-white rounded-[14px] px-6 py-8 text-center">
                  <span className="text-[14px] font-medium text-[#0A0A0A]">{data.openai ? 'No Claude Code, Claude Cowork, ChatGPT or Codex spend' : 'No Code or Cowork spend'} {when}.</span>
                </div>
                {/* Claude in Office: an estimate, never part of the Cowork review */}
                {data.officeShown !== false && <OfficeSpendPanel data={data.office} scope="person" month={pastMonth} />}
              </>
            ) : (
              <>
                <DoThis items={routes} name={firstName} whose={whose} when={when} />

                {data.scheduledTasks.length > 0
                  ? <ScheduledTasks tasks={data.scheduledTasks} isCurrentMonth={data.isCurrentMonth} />
                  : <Panel title="Scheduled tasks"><Muted>No sessions started by a scheduled task {when}.</Muted></Panel>}

                <WhereTheMoneyGoes data={data} name={firstName} showAll={showAllWork} onShowAll={setShowAllWork} />

                {/* Claude in Office: an estimate, never part of the Cowork review */}
                {data.officeShown !== false && <OfficeSpendPanel data={data.office} scope="person" month={pastMonth} />}

                <Fold title="Cost drivers (models, cost by type, cache)" open={driversOpen} onOpenChange={setDriversOpen}>
                  <CostDrivers report={data.modelEfficiency} />
                </Fold>

                <Fold
                  title={`Sessions: ${data.sessionsTotal}, most expensive first`}
                  caption={data.sessionsTotal > data.sessions.length ? `Top ${data.sessions.length} of ${data.sessionsTotal}` : undefined}
                  open={sessionsOpen}
                  onOpenChange={setSessionsOpen}
                >
                  <div className="border-t border-[#EAEAEA]">
                    {data.sessions.map(s => <SessionRow key={s.surface + s.sessionId} s={s} userId={data.userId} canSeePrompts={data.canSeePrompts} />)}
                  </div>
                  <PanelFoot>Active time counts the gaps of 30 minutes or less between events, so a session left open overnight isn&apos;t counted as worked time.</PanelFoot>
                </Fold>
              </>
            )}
          </>
        )}
      </PageBody>
      </TierNamesContext.Provider>
      </OpenAiContext.Provider>
    </>
  );
}

export default function SpendReviewPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <SpendReviewContent />
    </Suspense>
  );
}
