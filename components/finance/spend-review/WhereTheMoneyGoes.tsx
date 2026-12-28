// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The table of kinds of work by spend.
import { useState } from 'react';
import { sessionsFact } from '@/lib/finance/spend-review-format';
import { prettyModel } from '@/components/finance/ModelEfficiencySection';
import { monthName, money, pct } from '@/components/spend-review/shared';
import { Panel, T, B, Tag, Pill, Bar, cx } from '@/components/precision/ui';
import { displayDefinition } from '@/lib/pulse/code/work-type-labels';
import type { ModelAdvice, WorkRow, Review } from '@/components/finance/spend-review/types';
import { inSentence, useSurfaceName } from '@/components/finance/spend-review/names';
import { EARLY_MONTH_DAYS } from '@/components/finance/spend-review/early-month';
import { Chevron } from '@/components/finance/spend-review/Fold';
import { MIN_WORK_SHARE_FOR_ROUTES } from '@/lib/finance/spend-review/limits';
import { WorkDetail } from '@/components/finance/spend-review/WorkDetail';

/** "Build, deploy and tooling" → "build, deploy and tooling" for use inside a sentence. */
/** A kind-of-work label inside a sentence: lower case, keeping acronyms such as API. */
function lowerFirst(label: string): string {
  return label.split(' ').map((w) => (/^[A-Z0-9]{2,}$/.test(w) ? w : w.toLowerCase())).join(' ');
}

/** "Where the money goes" opens on the top kinds of work by spend. */
const TOP_WORK_SHOWN = 5;

function ReviewChip({ w }: { w: WorkRow }) {
  const models = w.routes.filter((r): r is ModelAdvice => r.kind === 'model');
  const tools = w.routes.filter(r => r.kind === 'tool').length;
  const chips: { label: string; tone: 'info' | 'good' | 'warn' | 'neutral' }[] = [];
  if (w.routes.some(r => r.kind === 'context')) chips.push({ label: 'Long conversations', tone: 'info' });
  for (const model of models) {
    chips.push(model.direction === 'save'
      ? { label: `Save with ${prettyModel(model.toModel)}`, tone: 'good' }
      : model.direction === 'trial'
        ? { label: `Trial ${prettyModel(model.toModel)}`, tone: 'warn' }
        : { label: `Try ${prettyModel(model.toModel)}`, tone: 'neutral' });
  }
  if (tools > 0) chips.push({ label: `${tools} tool${tools === 1 ? '' : 's'}`, tone: 'info' });
  if (chips.length === 0) {
    const why = !w.workKey ? 'Not classified' : !w.peer || w.peer.typicalSessionUsd === null ? 'Too few colleagues' : w.share < MIN_WORK_SHARE_FOR_ROUTES ? 'Small share of spend' : 'No better route';
    return <span className="text-[13px] text-[#B3B3B3]">{why}</span>;
  }
  return (
    <span className="inline-flex flex-wrap gap-1 justify-end">
      {chips.map(c => <Pill key={c.label} tone={c.tone}>{c.label}</Pill>)}
    </span>
  );
}

/** One kind of work in "Where the money goes"; the row opens in place on its detail. */
function WorkTableRow({ w, open, onToggle, modelOrder, name, when, peerDays }: {
  w: WorkRow; open: boolean; onToggle: () => void; modelOrder: string[]; name: string; when: string; peerDays: number;
}) {
  const sn = useSurfaceName();
  // No session of this work had a price, so there is no typical session either.
  const unpriced = w.spendUsd === 0 && w.typicalSessionUsd === null;
  const detailId = `work-${w.key}`;
  return (
    <>
      <tr className={cx(T.row, 'cursor-pointer', open && 'bg-[#FAFAFA]')} onClick={onToggle}>
        <td className={cx(T.td, 'min-w-[10rem]')}>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={detailId}
            onClick={e => { e.stopPropagation(); onToggle(); }}
            className="flex items-start gap-1.5 text-left"
            title={w.definition && w.definition.toLowerCase() !== w.label.toLowerCase() ? `Covers: ${displayDefinition(w.definition)}` : undefined}
          >
            <Chevron open={open} />
            <span className="min-w-0">
              <span className="block font-medium text-[#0A0A0A] hover:text-[#1F6F8B] leading-snug">{w.label}</span>
              <span className="mt-0.5 flex items-center gap-1.5 text-[13px] text-[#8F8F8F]">
                <span>{sn(w.surface)}</span>
                {w.workKey && (
                  <span className="inline-flex items-center gap-1 text-[#1F6F8B]"><span className="w-1.5 h-1.5 rounded-full bg-[#6BA3B8]" />AI-judged</span>
                )}
              </span>
              {/* Phones: the typical session and route columns are hidden, so they show here. */}
              <span className="sm:hidden mt-1 flex flex-col items-start gap-1 text-[13px] text-[#666666]">
                <span>Typical session {w.typicalSessionUsd === null ? 'not measured' : money(w.typicalSessionUsd)}{w.peer?.typicalSessionUsd != null ? `, colleagues ${money(w.peer.typicalSessionUsd)}` : ''}</span>
                <ReviewChip w={w} />
              </span>
            </span>
          </button>
        </td>
        <td className={cx(T.tdRight, 'whitespace-nowrap w-[22%] min-w-[8rem]')}>
          <span className="block font-medium text-[#1F6F8B]">{unpriced ? 'Not priced' : money(w.spendUsd)}</span>
          {!unpriced && <span className="block text-[13px] text-[#8F8F8F]">{pct(w.share)} of spend</span>}
          <span className="block mt-1"><Bar pct={unpriced ? 0 : Math.max(1, Math.round(w.share * 100))} tone="measured" height={4} /></span>
        </td>
        <td className={cx(T.tdRight, 'whitespace-nowrap hidden sm:table-cell')}>
          <span className="block text-[#0A0A0A]">{w.typicalSessionUsd === null ? <span className="text-[#8F8F8F]">not measured</span> : money(w.typicalSessionUsd)}</span>
          <span className="block text-[13px] text-[#8F8F8F] min-h-[1rem]">{w.peer?.typicalSessionUsd != null && `colleagues ${money(w.peer.typicalSessionUsd)}`}</span>
        </td>
        <td className={cx(T.tdRight, 'hidden sm:table-cell')}><ReviewChip w={w} /></td>
      </tr>
      {open && (
        <tr id={detailId} className="bg-[#FAFAFA]">
          <td colSpan={4} className="px-4 pb-4 pt-1">
            <WorkDetail w={w} name={name} when={when} peerDays={peerDays} modelOrder={modelOrder} />
          </td>
        </tr>
      )}
    </>
  );
}

/** Today's Model efficiency rows and per-kind cards, as one table whose rows open on the detail. */
export function WhereTheMoneyGoes({ data, name, showAll, onShowAll }: { data: Review; name: string; showAll: boolean; onShowAll: (v: boolean) => void }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const sn = useSurfaceName();
  const when = data.isCurrentMonth ? 'this month' : `in ${monthName(data.period)}`;
  const classified = data.work.filter(w => w.workKey).reduce((a, w) => a + w.spendUsd, 0);
  const top = data.work.find(w => w.workKey && w.spendUsd > 0);
  const rows = showAll ? data.work : data.work.slice(0, TOP_WORK_SHOWN);
  return (
    <Panel
      title="Where the money goes"
      badge={<Tag tone="judged">AI-judged kinds</Tag>}
      subtitle={<>Kind of work is <span className="text-[#1F6F8B]">AI-judged</span>; spend and model split are <span className="text-[#1F6F8B] font-medium">measured</span>. Open a row for the detail.</>}
      flush
    >
      {top && classified > 0 && (
        <p className="m-0 px-4 pt-3 pb-1 text-[14px] leading-6 text-[#0A0A0A]">
          {pct(top.share)} of {inSentence(name)}&apos;s spend {when} went on {sn(top.surface)} sessions judged as {lowerFirst(top.label)}.
          {data.isCurrentMonth && new Date().getUTCDate() <= EARLY_MONTH_DAYS && (
            <span className="text-[#666666]"> Early in the month: so far {sessionsFact(top)}.</span>
          )}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th scope="col" className={T.th}>Kind of work</th>
              <th scope="col" className={T.thRight}>Spend</th>
              <th scope="col" className={cx(T.thRight, 'hidden sm:table-cell')}>Typical session</th>
              <th scope="col" className={cx(T.thRight, 'hidden sm:table-cell')}>Route</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(w => (
              <WorkTableRow
                key={w.key}
                w={w}
                open={openKey === w.key}
                onToggle={() => setOpenKey(k => (k === w.key ? null : w.key))}
                modelOrder={data.modelEfficiency.modelOrder}
                name={name}
                when={when}
                peerDays={data.peerWindowDays}
              />
            ))}
          </tbody>
        </table>
      </div>
      <div className="px-4 py-2.5 border-t border-[#F2F2F2] flex items-center gap-x-4 gap-y-1 flex-wrap">
        {data.work.length > TOP_WORK_SHOWN && (
          <button type="button" onClick={() => onShowAll(!showAll)} className={B.link}>
            {showAll ? `Show the top ${TOP_WORK_SHOWN} only` : `Show all ${data.work.length} kinds of work`}
          </button>
        )}
        <span className="sm:ml-auto text-[13px] text-[#8F8F8F]">
          Colleague figures cover other people&apos;s sessions of the same kind of work in the last {data.peerWindowDays} days, and only show when at least three people did it. Colleagues are never named.
        </span>
      </div>
    </Panel>
  );
}
