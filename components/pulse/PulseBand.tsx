// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

/**
 * The Dashboard's Work Pulse section: the four signals as plain questions (panel 10), how deep
 * the work is this month against last (11), the Developer Pulse panel passed in (12), and which
 * skills and connectors are spreading (13). Figures come from /api/pulse/org-summary; every
 * sentence is written here from them, never by the AI.
 */
import { Fragment, useEffect, useState } from 'react';
import Link from 'next/link';
import { Panel, Tag, Muted, Empty, Segmented, LOAD_FAILED } from '@/components/precision/ui';
import { WORK_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';
import { useOpenAiOnly } from '@/components/shared/VendorSwitch';
import { figuresState } from '@/components/shared/figures-state';
import { useSessionRole } from '@/components/shared/useSessionRole';
import { useAskPageNote } from '@/components/ask/useAskAvailable';
import { deepWords, tierNamesOr, type TierNames } from '@/lib/pulse/tier-names';
import { NEW_WAYS_OF_WORKING } from '@/lib/pulse/cowork/coaching-words';
import { QuestionCard, DASH, DASH_SHADES, shareWords, cap } from '@/components/dashboard/QuestionCard';
import { skillLabel, connectorLabel } from '@/components/dashboard/tool-names';

type Tier = { t1: number; t2: number; t3: number };

interface SpreadRow { name: string; people: number; priorPeople: number; isNew: boolean }

export interface OrgSummary {
  tierNames?: TierNames | null;
  signalCards: { oti: number | null; dds: number | null; psr: number | null; ors: number | null };
  tierCounts: Tier;
  dashboard?: {
    window?: 'month' | 'quarter';
    tierCounts?: Tier;
    weeks: number[];
    otiWeeks: Array<number | null>;
    orsWeeks: Array<number | null>;
    tierWeeks: Array<Tier | null>;
    priorTierCounts: Tier;
    capabilityWeeks: number[];
    capabilitiesRecent: number;
    capabilitiesPending: number;
    skillSpread: { total: number; rows: SpreadRow[] };
    connectorSpread: { total: number; rows: SpreadRow[] };
    /** Counted once per product used, so All is Claude plus ChatGPT. */
    activePeople30d: number;
    /** All view only: the same count for Claude and for ChatGPT (someone using both counts in each). */
    activePeopleByVendor30d?: { claude: number; openai: number } | null;
    deepPeople30d?: number;
    /** People with at least five judged tasks, all administrative in every product: the "See who" list's length. */
    adminOnlyPeople?: number;
    /** People with no such work and too little judged to say. */
    tooLittlePeople?: number;
    /** People who did that work in another product than one they used here. */
    elsewherePeople?: number;
    deepPeopleWeeks?: number[];
    frontierPeople30d?: number;
    /** Frontier tasks in the window, the total "half" is half of. */
    frontierTasks30d?: number;
    /** The share of frontier tasks done by the frontierHalfPeople. */
    frontierHalfShare?: number | null;
    /** The first day judged tasks are kept from, when that is inside the window (older ones were deleted by retention). */
    keptFrom?: number | null;
    frontierHalfPeople?: number | null;
    /** On All, the half-the-work count for each product; frontierHalfPeople is their sum. */
    frontierHalfSplit?: { claude: number; openai: number } | null;
    frontierTopShare?: number | null;
  };
}

const [T1, T2, T3] = DASH_SHADES;

const total = (t: Tier) => t.t1 + t.t2 + t.t3;
const deep = (t: Tier) => (total(t) > 0 ? (t.t2 + t.t3) / total(t) : null);
const pct = (v: number) => `${Math.round(v * 100)}%`;

/* ── 10: Work Pulse, four questions ─────────────────────────────── */

export function WorkPulsePanel({ data, product, title = 'Work Pulse', actions = false }: { data: OrgSummary; product: string; title?: string; /** Add a line under each card saying what to do. */ actions?: boolean }) {
  const names = data.tierNames ?? undefined;
  const t = tierNamesOr(names);
  const deepName = deepWords(names);
  const d = data.dashboard;
  // The review queue is an admin page and only admins confirm other people's work, so only they get the link.
  const isAdmin = useSessionRole() === 'admin';
  const q = d?.window === 'quarter';
  const keptDay = d?.keptFrom ? new Date(d.keptFrom * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : null;
  const span = keptDay ? `the weeks since ${keptDay}` : q ? 'the last quarter' : 'the last 30 days';
  const prior = q ? 'the quarter before' : 'the 30 days before';
  // Tell Ask the data's drawer which window this panel shows.
  useAskPageNote('work-pulse', d ? `The Work Pulse panel shows ${q ? 'the last quarter (the last 13 completed weeks)' : 'the last 30 days'}.` : null);
  const tc = d?.tierCounts ?? data.tierCounts;
  const now = deep(tc);
  const before = d ? deep(d.priorTierCounts) : null;
  const people = d?.deepPeople30d ?? null;
  const active = d?.activePeople30d ?? null;
  const adminOnly = d?.adminOnlyPeople ?? 0;
  const tooLittle = d?.tooLittlePeople ?? 0;
  const elsewhere = d?.elsewherePeople ?? 0;
  // What the people not doing that work did, the first sentence naming what is counted.
  const rest = people === active ? [] : [
    { n: adminOnly, one: 'hands over', many: 'hand over', what: <>only {t.t1.toLowerCase()} work (<Link href={`/pulse/people?list=admin-only&window=${q ? 'quarter' : 'month'}`} className="text-[#1F6F8B] font-medium hover:underline">See who</Link>).</> },
    { n: tooLittle, one: 'has', many: 'have', what: 'too few judged tasks to tell.' },
    { n: elsewhere, one: 'does', many: 'do', what: 'deeper work in another product.' },
  ].filter(x => x.n > 0);
  const restSentences = rest.map((x, i) => <>{x.n.toLocaleString('en-GB')}{i === 0 ? (x.n === 1 ? ' person' : ' people') : ''} {x.n === 1 ? x.one : x.many} {x.what}</>);
  const half = d?.frontierHalfPeople ?? null;
  const frontierTasks = d?.frontierTasks30d ?? null;
  const answer = people !== null && active !== null && people > 0
    ? <><b>{people} of {active}</b> people handed {product} {deepName} work in {span}{now !== null ? <>, and <b>{shareWords(now)}</b> {shareWords(now) === 'all' ? '' : 'of all '}the tasks they gave it were {deepName}</> : null}.</>
    : now !== null
      ? <><b>{cap(shareWords(now))}</b> of the tasks people handed {product} in {span} were {deepName}.</>
      : null;
  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] px-4 py-3.5">
      <div className="flex items-baseline gap-2 flex-wrap">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A]">{title}</h2>
        <Tag tone="neutral">AI-judged</Tag>
        <span className="ml-auto text-[12px] text-[#8F8F8F]">{keptDay
          ? `Since ${keptDay}: older tasks are not kept`
          : before !== null
            ? (q ? 'Last quarter against the quarter before' : 'Last 30 days against the 30 before')
            : (q ? 'Last quarter' : 'Last 30 days')}</span>
      </div>
      {answer && <p className="m-0 mt-2 text-[14px] leading-[22px] text-[#1A1A1A] [&_b]:font-semibold">{answer}</p>}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-2.5 mt-3">
        <QuestionCard
          question={`People doing ${deepName} work`}
          value={people !== null && active !== null ? `${people} of ${active}` : undefined}
          unit="people"
          trend={d?.deepPeopleWeeks}
          trendKind="bars"
          notMeasured={people === null ? 'No classified work yet' : undefined}
          todo={actions && people !== null && active !== null
            ? restSentences.length > 0 ? <>{restSentences.map((x, i) => <Fragment key={i}>{i > 0 ? ' ' : ''}{x}</Fragment>)}</>
              : active === 0 ? undefined
                : people === active ? <>Everyone active is doing some {deepName} work.</> : <>The others have since been deactivated.</>
            : undefined}
        />
        <QuestionCard
          question={`Tasks that are ${deepName}`}
          value={now !== null ? `${(tc.t2 + tc.t3).toLocaleString('en-GB')} (${pct(now)}) of ${total(tc).toLocaleString('en-GB')}` : undefined}
          unit="tasks"
          change={now !== null && before !== null
            ? (Math.round(now * 100) === Math.round(before * 100) ? `the same as ${prior}` : `${now > before ? 'up' : 'down'} from ${pct(before)} ${prior}`)
            : undefined}
          trend={d?.tierWeeks.map(t => (t ? deep(t) : null))}
          notMeasured={now === null ? `No classified work in ${span}` : undefined}
          todo={actions && now !== null && before !== null
            ? (Math.round(now * 100) > Math.round(before * 100) ? 'Rising. Nothing to do.'
              : Math.round(now * 100) < Math.round(before * 100) ? 'Falling. See the departments below.' : 'Steady.')
            : undefined}
        />
        <QuestionCard
          question="New ways of working"
          value={d ? (d.capabilitiesRecent === 0 ? 'None' : String(d.capabilitiesRecent)) : undefined}
          unit={q ? 'confirmed last quarter' : 'confirmed in the last 30 days'}
          sub={d && d.capabilitiesPending > 0
            ? (isAdmin
              ? <Link href="/admin/pulse?tab=overview" className="text-[#1F6F8B] font-medium hover:underline">{d.capabilitiesPending} waiting for your review</Link>
              : `${d.capabilitiesPending} waiting for review`)
            : undefined}
          trend={d?.capabilityWeeks}
          trendKind="bars"
          notMeasured={!d ? 'Not available' : undefined}
          todo={actions && d ? (d.capabilitiesPending > 0 ? (isAdmin ? 'Confirm the ones that are real, below.' : 'Each person, or an admin, confirms the ones that are real.') : 'Nothing waiting for review.') : undefined}
        />
        <QuestionCard
          question={`${t.t3} work`}
          value={half !== null && d ? <span className="text-[14px] leading-5 font-normal tracking-normal">{(d.frontierPeople30d ?? 0).toLocaleString('en-GB')} people did {(frontierTasks ?? 0).toLocaleString('en-GB')} {t.t3.toLowerCase()} tasks. {half.toLocaleString('en-GB')} of them did 50% of those tasks.</span> : undefined}
          notMeasured={half === null ? `No ${t.t3.toLowerCase()} work in ${span}` : undefined}
        />
      </div>
      <p className="m-0 mt-3 pt-2.5 border-t border-dashed border-[#EAEAEA] text-[12px] text-[#8F8F8F]">
        {t.t2} and {t.t3} are the top two tiers Claude judges each task against; the rest are {t.t1.toLowerCase()}. New ways of working: {NEW_WAYS_OF_WORKING} {q ? 'Bars and lines show the quarter week by week.' : 'Bars and lines show the last 8 weeks.'} <Link href="/pulse/cio" className="text-[#1F6F8B] font-medium hover:underline">Open Work Pulse</Link>
      </p>
    </section>
  );
}

/* ── 11: How deep is the work? This month against last ─────────── */

export function DepthPanel({ now, before, product, names }: { now: Tier; before: Tier | null; product: string; names?: TierNames }) {
  const tn = tierNamesOr(names);
  if (total(now) === 0) {
    return <Panel title="How deep is the work?" right={<Tag tone="neutral">AI-judged</Tag>}><Muted>No classified work in the last 30 days.</Muted></Panel>;
  }
  const f = (t: Tier) => (total(t) > 0 ? t.t3 / total(t) : 0);
  const hasBefore = before !== null && total(before) > 0;
  const answer = hasBefore
    ? <>{tn.t3} work {Math.round(f(now) * 100) === Math.round(f(before!) * 100) ? 'held at' : `${f(now) > f(before!) ? 'rose' : 'fell'} from ${pct(f(before!))} to`} <b>{pct(f(now))}</b> of everything people handed {product}.</>
    : <>{tn.t3} work was <b>{pct(f(now))}</b> of everything people handed {product} in the last 30 days.</>;
  const row = (label: string, t: Tier, bold: boolean) => (
    <div className="grid grid-cols-[96px_minmax(0,1fr)_44px] gap-2.5 items-center text-[13px] py-1.5">
      <span className="text-[#333333]">{label}</span>
      <div className="flex h-[14px] rounded-[3px] overflow-hidden gap-[2px]">
        {t.t1 > 0 && <span style={{ flex: t.t1, background: T1 }} title={`${tn.t1} ${pct(t.t1 / total(t))}`} />}
        {t.t2 > 0 && <span style={{ flex: t.t2, background: T2 }} title={`${tn.t2} ${pct(t.t2 / total(t))}`} />}
        {t.t3 > 0 && <span style={{ flex: t.t3, background: T3 }} title={`${tn.t3} ${pct(t.t3 / total(t))}`} />}
      </div>
      <span className={`text-right tabular-nums ${bold ? 'font-semibold text-[#0A0A0A]' : 'text-[#666666]'}`}>{pct(f(t))}</span>
    </div>
  );
  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] px-4 py-3.5 h-full">
      <div className="flex items-baseline gap-2">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A]">How deep is the work?</h2>
        <Tag tone="neutral">AI-judged</Tag>
        <span className="ml-auto text-[12px] text-[#8F8F8F]">Last 30 days</span>
      </div>
      <p className="m-0 mt-2 mb-2 text-[14px] leading-[22px] text-[#1A1A1A] [&_b]:font-semibold">{answer}</p>
      {hasBefore && row('30 days before', before!, false)}
      {row('Last 30 days', now, true)}
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 mt-2 text-[12px] text-[#666666]">
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-[2px]" style={{ background: T1 }} />{tn.t1}</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-[2px]" style={{ background: T2 }} />{tn.t2}</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-[2px]" style={{ background: T3 }} />{tn.t3}</span>
      </div>
    </section>
  );
}

/* ── 13: Which skills and connectors are spreading? ─────────────── */

const UNNAMED = 'custom_skill';

function formatName(kind: 'skills' | 'connectors', name: string): string {
  // Every skill whose name Claude held back, together.
  if (kind === 'skills' && name === UNNAMED) return 'Skills with no name sent';
  return kind === 'skills' ? skillLabel(name) : connectorLabel(name);
}

function SpreadPanel({ skills, connectors, activePeople, split, product }: { skills: { total: number; rows: SpreadRow[] }; connectors: { total: number; rows: SpreadRow[] }; activePeople: number; split?: { claude: number; openai: number } | null; product: string }) {
  const [kind, setKind] = useState<'skills' | 'connectors'>('skills');
  const list = kind === 'skills' ? skills : connectors;
  const one = kind === 'skills' ? 'skill' : 'connector';
  const rows = list.rows;
  // The unnamed row is many skills in one: counted, never said to be new, growing or spreading.
  const isUnnamed = (r: SpreadRow) => kind === 'skills' && r.name === UNNAMED;
  const named = rows.filter(r => !isUnnamed(r));
  const grower = [...named].sort((a, b) => (b.people - b.priorPeople) - (a.people - a.priorPeople))[0];
  const answer = named.length === 0
    ? <>No {rows.length > 0 ? 'named ' : ''}{kind} used in the last 30 days.</>
    : grower && grower.people - grower.priorPeople > 0
      ? <><b>{formatName(kind, grower.name)}</b> reached {grower.people} {grower.people === 1 ? 'person' : 'people'} in the last 30 days, up from {grower.priorPeople}.</>
      : <>No {one} is spreading: <b>{formatName(kind, named[0].name)}</b> reaches the most people, {named[0].people}.</>;
  const max = Math.max(1, activePeople, ...rows.map(r => r.people));
  const change = (r: SpreadRow) => {
    const d = r.people - r.priorPeople;
    return d === 0 ? 'same' : d > 0 ? `+${d}` : `−${-d}`;
  };
  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] px-4 py-3.5">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A]">Which skills and connectors are spreading?</h2>
        <Tag tone="neutral">Measured</Tag>
        <span className="ml-auto flex items-center gap-3">
          <span className="text-[12px] text-[#8F8F8F]">Last 30 days</span>
          <Segmented label="Skills or connectors" value={kind} onChange={setKind} options={[{ value: 'skills', label: 'Skills' }, { value: 'connectors', label: 'Connectors' }]} />
        </span>
      </div>
      <p className="m-0 mt-2 mb-2 text-[14px] leading-[22px] text-[#1A1A1A] [&_b]:font-semibold">{answer}</p>
      {rows.length > 0 && (
        <div>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_90px] gap-3 text-[12px] text-[#8F8F8F] py-1 border-b border-[#EAEAEA]">
            <span>{kind === 'skills' ? 'Skill' : 'Connector'}</span><span>People using it, of {activePeople.toLocaleString('en-GB')}</span><span className="text-right">Change</span>
          </div>
          {rows.map(r => {
            const grew = isUnnamed(r) ? 0 : r.people - r.priorPeople;
            return (
              <div key={r.name} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_90px] gap-3 items-center text-[13px] py-1.5 border-b border-[#F2F2F2] last:border-b-0">
                <span className="truncate text-[#0A0A0A]">
                  {formatName(kind, r.name)}
                  {r.isNew && !isUnnamed(r) && <span className="ml-1.5 text-[10px] font-bold text-[#1F6F8B] bg-[#E4EFF3] rounded-[3px] px-1 align-[1px]">NEW</span>}
                </span>
                <span className="relative h-[6px] rounded-[3px] bg-[#F1F1F3]"><span className="absolute inset-y-0 left-0 rounded-[3px]" style={{ width: `${(r.people / max) * 100}%`, background: DASH }} /></span>
                <span className={`text-right tabular-nums ${grew > 0 ? 'font-semibold text-[#0A0A0A]' : 'text-[#666666]'}`}>{isUnnamed(r) ? r.people : `${r.people} · ${change(r)}`}</span>
              </div>
            );
          })}
        </div>
      )}
      <p className="m-0 mt-3 pt-2.5 border-t border-dashed border-[#EAEAEA] text-[12px] text-[#8F8F8F]">
        {`${activePeople.toLocaleString('en-GB')} people used ${product === 'ChatGPT' ? 'ChatGPT' : product === 'Claude' ? 'Claude Cowork and apps' : 'Claude Cowork and apps or ChatGPT'} in the last 30 days. `}
        {split && split.openai > 0 ? `${split.claude.toLocaleString('en-GB')} on Claude, ${split.openai.toLocaleString('en-GB')} on ChatGPT (someone using both counts in each). ` : ''}
        Bars count the people using each {one}, not how often it was used, so one that is spreading stands out. Change is against the 30 days before; new means first used in the last 30 days.
        {list.total > rows.length ? ` Top ${rows.length} of ${list.total} shown.` : ''} <Link href="/library" className="text-[#1F6F8B] font-medium hover:underline">See all on the S&amp;C Board</Link>
      </p>
    </section>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function PulseBand({ children, vendor = 'all', showVendor = false }: {
  children?: React.ReactNode;
  /** The dashboard's vendor switch: narrows every figure here. */
  vendor?: Vendor;
  /** OpenAI data is present: name both products in the sentences. */
  showVendor?: boolean;
}) {
  const openaiOnly = useOpenAiOnly();
  const [data, setData] = useState<OrgSummary | null>(null);
  const [loadedView, setLoadedView] = useState<Vendor | null>(null);
  const [failedView, setFailedView] = useState<Vendor | null>(null);

  useEffect(() => {
    let current = true; // false once another view is chosen: its answer is not this one's
    setFailedView(null);
    fetch(`/api/pulse/org-summary?vendor=${vendor}`)
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => { if (current) { setData(d); setLoadedView(vendor); } })
      .catch(() => { if (current) { setData(null); setLoadedView(null); setFailedView(vendor); } });
    return () => { current = false; };
  }, [vendor]);

  const state = figuresState(vendor, loadedView, failedView);
  const loading = state === 'loading';
  const failed = state === 'failed';

  const product = vendor === 'openai' ? 'ChatGPT' : vendor === 'claude' || !showVendor ? 'Claude' : 'Claude and ChatGPT';
  const hasData = data && (
    data.signalCards.oti !== null || data.signalCards.dds !== null || data.signalCards.psr !== null || data.signalCards.ors !== null ||
    total(data.tierCounts) > 0
  );

  return (
    <div className="flex flex-col gap-4">
      {loading && <Panel><Muted>Loading Work Pulse…</Muted></Panel>}
      {!loading && failed && <Panel title="Work Pulse"><Muted>{LOAD_FAILED}</Muted></Panel>}
      {!loading && !failed && !hasData && <Empty title="No Work Pulse data yet">Work appears here once Claude has classified it.</Empty>}
      {!loading && !failed && hasData && data && (
        <>
          {vendor !== 'all' && !openaiOnly && (
            <p className="m-0 -mb-2 text-[13px] text-[#8F8F8F]">
              Work Pulse shows {WORK_PULSE_VENDOR_LABELS[vendor]} only{vendor === 'openai' ? ', and Developer Pulse below shows Codex only' : ', and Developer Pulse below shows Claude Code only'}.
            </p>
          )}
          <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 items-stretch">
            <WorkPulsePanel data={data} product={product} />
            <DepthPanel now={data.tierCounts} before={data.dashboard?.priorTierCounts ?? null} product={product} names={data.tierNames ?? undefined} />
          </div>
        </>
      )}

      {/* One place whatever the state, so the panel inside loads once: placed differently while
          loading and once loaded, React would treat it as a new panel and fetch its data again. */}
      {children}

      {!loading && !failed && hasData && data?.dashboard && (
        <SpreadPanel skills={data.dashboard.skillSpread} connectors={data.dashboard.connectorSpread} activePeople={data.dashboard.activePeople30d} split={data.dashboard.activePeopleByVendor30d} product={product} />
      )}
    </div>
  );
}
