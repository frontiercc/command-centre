// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useSessionAccess } from '@/components/shared/useSessionRole';
import { measuredTimeText } from '@/lib/usecases/value';
import {
  PageBody, Toolbar, Panel, PanelFoot, Strip, Figure, T, Tag, Pill, Notice, Empty, Spark, cx, Muted,
} from '@/components/precision/ui';

interface GovernanceBet {
  id: string;
  title: string;
  ownerDisplayName: string | null;
  departments: string[];
  lifecycle: string;
  weeksInLifecycle: number | null;
  measured: {
    distinctUsers: number; sessions: number; hours: number | null;
    platformSessions?: PlatformSessions;
    platformHours?: { claude: number | null; openai: number | null };
    productSessions?: ProductSessions;
    productHours?: ProductHours;
    sessionsThisWeek?: number;
    hiddenActivity?: boolean;
  };
  estimated: { hoursRecovered: number };
  series: Array<number | null>;
}

/** Matched sessions per vendor, 13 completed weeks; openai null while ChatGPT and Codex are hidden. */
interface PlatformSessions { claude: number; openai: number | null }

/** The same sessions, and their measured hours, per product; ChatGPT and Codex null while hidden. */
interface ProductSessions { cowork: number; code: number; chat: number; chatgpt: number | null; codex: number | null; unrecorded: number }
interface ProductHours { cowork: number | null; code: number | null; chat: number | null; chatgpt: number | null; codex: number | null; unrecorded: number | null }


interface GovernanceWorkflow {
  id: string;
  title: string;
  lifecycle: string;
  series: Array<number | null>;
  measuredHours: number | null;
  distinctUsers: number;
  platformSessions?: PlatformSessions;
  productSessions?: ProductSessions;
  sessionsThisWeek?: number;
  hiddenActivity?: boolean;
}

interface GovernanceRollup {
  window: { weeks: number; endsWeekStart: number; label: string };
  headline: { declared: number; adopted: number; piloting: number; atRisk: number; notSeen: number };
  value: {
    hoursRecovered: number;
    dollarsRecovered: number;
    isEstimate: true;
    calibration: { minutesPerSession: number; loadedCompAnnual: number; workingHoursPerYear: number };
  };
  narrative: string;
  bets: GovernanceBet[];
  allWorkflows: GovernanceWorkflow[];
  allWorkflowsTotal: number;
}

const LIFECYCLE_ORDER = ['adopted', 'piloting', 'at_risk', 'not_seen'] as const;

const LIFECYCLE_LABEL: Record<string, string> = {
  adopted: 'Adopted',
  piloting: 'Piloting',
  at_risk: 'At risk',
  not_seen: 'Not seen',
};

const LIFECYCLE_TONE: Record<string, 'good' | 'info' | 'warn' | 'neutral'> = {
  adopted: 'good',
  piloting: 'info',
  at_risk: 'warn',
  not_seen: 'neutral',
};

function formatCurrency(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}

function fmtHours(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/** Measured hours, as the use case's own page shows them. */
function fmtMeasured(hours: number): string {
  return measuredTimeText(Math.round(hours * 3600));
}

const PRODUCTS: Array<[keyof ProductSessions, string]> = [
  ['cowork', 'Claude Cowork'], ['code', 'Claude Code'], ['chat', 'Claude Chat'], ['chatgpt', 'ChatGPT'], ['codex', 'Codex'],
  ['unrecorded', 'Product not recorded'],
];

/** The products with sessions, in the order above. */
function productsWithSessions(p: ProductSessions | undefined): Array<[keyof ProductSessions, string, number]> {
  if (!p) return [];
  return PRODUCTS.flatMap(([k, label]) => {
    const n = p[k];
    return n !== null && n > 0 ? [[k, label, n] as [keyof ProductSessions, string, number]] : [];
  });
}

/** "Claude Cowork 40 · Claude Code 6 · ChatGPT 13", the register's wording; null when no product has sessions. */
function sessionsSplit(p: ProductSessions | undefined): string | null {
  const with_ = productsWithSessions(p);
  return with_.length > 0 ? with_.map(([, label, n]) => `${label} ${n.toLocaleString('en-GB')}`).join(' · ') : null;
}

/**
 * "Claude Cowork 12.5h · Claude Code 3.0h", for each product with sessions;
 * one whose sessions carry no measured time reads "not measured".
 */
function hoursSplit(h: ProductHours | undefined, s: ProductSessions | undefined): string | null {
  if (!h || productsWithSessions(s).length === 0) return null;
  return PRODUCTS.filter(([k]) => (s?.[k] ?? 0) > 0 || h[k] !== null).map(([k, label]) => {
    const hours = h[k];
    return hours !== null ? `${label} ${fmtMeasured(hours)}` : `${label} not measured`;
  }).join(' · ');
}

/** Each product on its own line, so a narrow column does not cut the last one off. */
function onePerLine(split: string | null) {
  return split?.split(' · ').map(part => <div key={part}>{part}</div>);
}

function LifecyclePill({ lifecycle }: { lifecycle: string }) {
  return <Pill tone={LIFECYCLE_TONE[lifecycle] ?? 'neutral'}>{LIFECYCLE_LABEL[lifecycle] ?? lifecycle}</Pill>;
}

function GroupRow({ lifecycle, count, colSpan }: { lifecycle: string; count: number; colSpan: number }) {
  return (
    <tr className="border-t border-[#F2F2F2] bg-[#FAFAFA]">
      <td colSpan={colSpan} className="px-4 py-1.5 text-[13px] font-medium text-[#666666]">
        {LIFECYCLE_LABEL[lifecycle] ?? lifecycle} <span className="tabular-nums text-[#8F8F8F]">{count}</span>
      </td>
    </tr>
  );
}

/** A use case's name, linked only for those who can open a use case (admins and managers). */
function UseCaseName({ id, title, className }: { id: string; title: string; className: string }) {
  const { can } = useSessionAccess();
  return can('usecases.overview')
    ? <Link href={`/use-cases/${encodeURIComponent(id)}`} className={cx(className, 'hover:underline')}>{title}</Link>
    : <span className={className}>{title}</span>;
}

function BetsPanel({ bets, minutesPerSession }: { bets: GovernanceBet[]; minutesPerSession: number }) {
  // The per-product lines say which products did the work, so Claude Code and Codex work is visible.
  const split = (bet: GovernanceBet) => productsWithSessions(bet.measured.productSessions).length > 0;
  const groups = LIFECYCLE_ORDER
    .map(lifecycle => ({ lifecycle, bets: bets.filter(b => b.lifecycle === lifecycle) }))
    .filter(g => g.bets.length > 0);
  return (
    <Panel
      title="Strategic bets"
      subtitle={<span className="tabular-nums">{bets.length}</span>}
      right={<><Tag tone="measured">Measured</Tag><Tag tone="judged">Estimate</Tag></>}
      flush
    >
      <div className="overflow-x-auto">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th scope="col" className={T.th}>Bet</th>
              <th scope="col" className={T.th}>Lifecycle</th>
              <th scope="col" className={T.th}>13-week trend</th>
              <th scope="col" className={T.thRight}>Sessions · users</th>
              <th scope="col" className={T.thRight}>Measured hours</th>
              <th scope="col" className={T.thRight}>Hours recovered (estimate)</th>
            </tr>
          </thead>
          {groups.map(group => (
            <tbody key={group.lifecycle}>
              <GroupRow lifecycle={group.lifecycle} count={group.bets.length} colSpan={6} />
              {group.bets.map(bet => {
                return (
                  <tr key={bet.id} className={T.row}>
                    <td className={cx(T.td, 'min-w-[220px]')}>
                      <UseCaseName id={bet.id} title={bet.title} className="font-semibold text-[#0A0A0A]" />
                      <div className="text-[13px] text-[#8F8F8F] mt-0.5">
                        Owner: {bet.ownerDisplayName ?? 'Unassigned'}
                        {bet.departments.length > 0 && <> · {bet.departments.join(', ')}</>}
                      </div>
                    </td>
                    <td className={T.td}>
                      <LifecyclePill lifecycle={bet.lifecycle} />
                      {bet.weeksInLifecycle !== null && (
                        <div className="text-[13px] text-[#8F8F8F] mt-1 whitespace-nowrap">
                          {bet.weeksInLifecycle === 0 ? 'Since this week' : `For ${bet.weeksInLifecycle} ${bet.weeksInLifecycle === 1 ? 'week' : 'weeks'}`}
                        </div>
                      )}
                    </td>
                    <td className={T.td}>
                      <span role="img" aria-label={`${bet.title} weekly sessions`}><Spark data={bet.series} width={96} /></span>
                    </td>
                    <td className={cx(T.tdRight, 'text-[#1F6F8B] whitespace-nowrap')}>
                      {/* "Piloting" never sits beside a bare 0: the lifecycle counts this week's sessions,
                          which the 13 completed weeks (sessions and users) do not include yet. */}
                      {bet.measured.sessions === 0 && (bet.measured.sessionsThisWeek ?? 0) > 0
                        ? `${bet.measured.sessionsThisWeek} ${bet.measured.sessionsThisWeek === 1 ? 'session' : 'sessions'} this week`
                        : bet.measured.sessions === 0 && bet.measured.hiddenActivity
                          ? 'Used in hidden products'
                          : <>{bet.measured.sessions} {bet.measured.sessions === 1 ? 'session' : 'sessions'}{' · '}{bet.measured.distinctUsers} {bet.measured.distinctUsers === 1 ? 'user' : 'users'}</>}
                      {split(bet) && (
                        <div className="text-[13px] tabular-nums mt-0.5">{onePerLine(sessionsSplit(bet.measured.productSessions))}</div>
                      )}
                    </td>
                    <td className={cx(T.tdRight, 'whitespace-nowrap')}>
                      {bet.measured.hours != null
                        ? <span className="text-[#1F6F8B]">{fmtMeasured(bet.measured.hours)}</span>
                        : <span className="text-[#8F8F8F]">Not measured</span>}
                      {split(bet) && (
                        <div className="text-[13px] tabular-nums text-[#1F6F8B] mt-0.5">{onePerLine(hoursSplit(bet.measured.productHours, bet.measured.productSessions))}</div>
                      )}
                    </td>
                    <td className={cx(T.tdRight, 'whitespace-nowrap text-[#1F6F8B]')}>
                      {bet.measured.sessions > 0 ? (
                        <>
                          ≈ {fmtHours(bet.estimated.hoursRecovered)} hrs
                          <div className="text-[13px]">est. {minutesPerSession} min × {bet.measured.sessions} {bet.measured.sessions === 1 ? 'session' : 'sessions'}</div>
                        </>
                      ) : (
                        // No completed-week sessions to estimate from yet: say so, not "≈ 0 hrs".
                        <span className="text-[#8F8F8F]">Not estimated</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </div>
    </Panel>
  );
}

function WorkflowsByLifecycle({ workflows, total }: { workflows: GovernanceWorkflow[]; total: number }) {
  if (workflows.length === 0) return (
    <Panel title="Other confirmed use cases" subtitle="Everything confirmed that is not marked as a strategic bet, grouped by lifecycle">
      <Muted>No other confirmed use cases yet.</Muted>
    </Panel>
  );
  const groups = LIFECYCLE_ORDER
    .map(lifecycle => ({ lifecycle, workflows: workflows.filter(wf => wf.lifecycle === lifecycle) }))
    .filter(g => g.workflows.length > 0);
  return (
    <Panel
      title="Other confirmed use cases"
      subtitle="Everything confirmed that is not marked as a strategic bet, grouped by lifecycle"
      right={<Tag tone="measured">Measured</Tag>}
      flush
    >
      <div className="overflow-x-auto">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th scope="col" className={T.th}>Title</th>
              <th scope="col" className={T.th}>Lifecycle</th>
              <th scope="col" className={T.th}>13-week trend</th>
              <th scope="col" className={T.th} title="Matched sessions in the last 13 completed weeks, by product">Sessions, 13 weeks</th>
              <th scope="col" className={T.thRight}>Measured hours</th>
              <th scope="col" className={T.thRight}>Users</th>
            </tr>
          </thead>
          {groups.map(group => (
            <tbody key={group.lifecycle}>
              <GroupRow lifecycle={group.lifecycle} count={group.workflows.length} colSpan={6} />
              {group.workflows.map(wf => (
                <tr key={wf.id} className={T.row}>
                  <td className={cx(T.td, 'max-w-[280px]')}>
                    <UseCaseName id={wf.id} title={wf.title} className="font-medium text-[#0A0A0A] truncate block" />
                  </td>
                  <td className={T.td}><LifecyclePill lifecycle={wf.lifecycle} /></td>
                  <td className={T.td}>
                    <span role="img" aria-label={`${wf.title} weekly sessions`}><Spark data={wf.series} width={96} /></span>
                  </td>
                  <td className={cx(T.td, 'text-[13px] tabular-nums whitespace-nowrap')}>
                    {sessionsSplit(wf.productSessions) ?? ((wf.sessionsThisWeek ?? 0) > 0
                      ? <span className="text-[#333333]">0 · {wf.sessionsThisWeek} this week</span>
                      : wf.hiddenActivity
                        ? <span className="text-[#333333]">0 · used in hidden products</span>
                        : <span className="text-[#8F8F8F]">0</span>)}
                  </td>
                  <td className={cx(T.tdRight, 'whitespace-nowrap')}>
                    {wf.measuredHours != null ? (
                      <span className="text-[#1F6F8B]">{fmtMeasured(wf.measuredHours)}</span>
                    ) : (
                      <span className="text-[#8F8F8F]">Not measured</span>
                    )}
                  </td>
                  <td className={T.tdRight}>{wf.distinctUsers}</td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
      {total > workflows.length && (
        <PanelFoot>
          Showing the top {workflows.length} of {total} confirmed use cases.
        </PanelFoot>
      )}
    </Panel>
  );
}

export default function UseCaseGovernancePage() {
  const { can } = useSessionAccess();
  const [data, setData] = useState<GovernanceRollup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notEnabled, setNotEnabled] = useState(false);

  useEffect(() => {
    fetch('/api/use-cases/governance')
      .then(r => {
        if (r.status === 404) { setNotEnabled(true); throw new Error('not enabled'); }
        if (!r.ok) throw new Error("Couldn't load this page. Try again.");
        return r.json();
      })
      .then(setData)
      .catch(e => { if (e.message !== 'not enabled') setError(e.message); })
      .finally(() => setLoading(false));
  }, []);

  if (loading) return (
    <>
      <TopBar title="Use Case Governance" subtitle="Declared strategic bets and their measured outcomes" />
      <LoadingSpinner />
    </>
  );

  if (notEnabled) return (
    <>
      <TopBar title="Use Case Governance" subtitle="Declared strategic bets and their measured outcomes" />
      <PageBody>
        <Empty title="Use Cases is not enabled on this instance">
          An admin can enable it under Admin → Use Cases.
        </Empty>
      </PageBody>
    </>
  );

  if (error) return (
    <>
      <TopBar title="Use Case Governance" subtitle="Declared strategic bets and their measured outcomes" />
      <PageBody>
        <Notice tone="error">Failed to load: {error}</Notice>
      </PageBody>
    </>
  );

  if (!data) return null;

  if (data.bets.length === 0) {
    return (
      <>
        <TopBar title="Use Case Governance" subtitle="Declared strategic bets and their measured outcomes" />
        <PageBody>
          <Empty title="No strategic bets yet.">
            {can('usecases.overview')
              ? <>Mark a use case as a board-level bet on the <Link href="/use-cases" className="text-[#1F6F8B] hover:underline">Use Cases register</Link>.</>
              : 'They appear here once an admin or manager marks a use case as a strategic bet.'}
          </Empty>
          <WorkflowsByLifecycle workflows={data.allWorkflows} total={data.allWorkflowsTotal} />
        </PageBody>
      </>
    );
  }

  const { headline, value, window: win } = data;
  const totalSessions = data.bets.reduce((acc, b) => acc + b.measured.sessions, 0);

  return (
    <>
      <TopBar title="Use Case Governance" subtitle="Declared strategic bets and their measured outcomes" />
      <PageBody>
        <Toolbar left={win.label} />

        <Strip cols={5}>
          <Figure label="Declared bets" value={headline.declared.toLocaleString()} />
          <Figure label="Adopted" value={headline.adopted.toLocaleString()} />
          <Figure label="Piloting" value={headline.piloting.toLocaleString()} />
          <Figure
            label="At risk"
            value={headline.atRisk.toLocaleString()}
            sub={headline.notSeen > 0 ? `${headline.notSeen} not seen` : undefined}
          />
          <Figure
            label={<span className="inline-flex items-center gap-1.5">Value recovered <Tag tone="judged">Estimate</Tag></span>}
            value={<>≈ {formatCurrency(value.dollarsRecovered)}</>}
            tone="judged"
            sub={`~${fmtHours(value.hoursRecovered)} hrs · est. ${value.calibration.minutesPerSession} min × ${totalSessions} ${totalSessions === 1 ? 'session' : 'sessions'} · loaded @ ${formatCurrency(value.calibration.loadedCompAnnual)}/yr`}
          />
        </Strip>

        {/* Narrative */}
        <Panel title="Summary">
          <p className="m-0 text-[14px] leading-6 text-[#333333]">{data.narrative}</p>
        </Panel>

        <BetsPanel bets={data.bets} minutesPerSession={value.calibration.minutesPerSession} />

        <WorkflowsByLifecycle workflows={data.allWorkflows} total={data.allWorkflowsTotal} />
      </PageBody>
    </>
  );
}
