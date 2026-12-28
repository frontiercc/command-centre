// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The opened row for one kind of work: its models, split and suggestions.
import { sessionsFact } from '@/lib/finance/spend-review-format';
import { shadeForModel, prettyModel, modelsByLabel } from '@/components/finance/ModelEfficiencySection';
import { money, pct } from '@/components/spend-review/shared';
import { Tag, SubHead, cx } from '@/components/precision/ui';
import { displayDefinition } from '@/lib/pulse/code/work-type-labels';
import WhereMoneyWent from '@/components/finance/WhereMoneyWent';
import { hasBreakdown } from '@/lib/finance/where-money-went';
import { MIN_WORK_SHARE_FOR_ROUTES } from '@/lib/finance/spend-review/limits';
import type { Surface, ModelFitRow, WorkRow } from '@/components/finance/spend-review/types';
import { inSentence, useTierNames } from '@/components/finance/spend-review/names';
import { routeKind, RouteText } from '@/components/finance/spend-review/RouteText';

function ModelTable({ rows, name, surface }: { rows: ModelFitRow[]; name: string; surface: Surface }) {
  const topTier = useTierNames(surface).t3;
  if (rows.length === 0) return null;
  const withColleagues = rows.some(r => r.colleagues);
  const showProduced = withColleagues && rows.some(r => r.colleagues?.producedRate != null);
  const rate = (v: number | null | undefined) => (v === null || v === undefined ? 'not measured' : pct(v));
  const th = 'font-medium px-3 py-1.5 whitespace-nowrap';
  const td = 'px-3 py-1.5 tabular-nums';
  return (
    <div className="flex flex-col gap-1.5">
      <SubHead>Models for this work</SubHead>
      <div className="border border-[#F2F2F2] rounded-[6px] overflow-x-auto">
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr className="text-left text-[#8F8F8F] bg-[#FAFAFA]">
              <th scope="col" className={th}>Model</th>
              <th scope="col" className={cx(th, 'text-right')}>Spend</th>
              <th scope="col" className={cx(th, 'text-right')}>Sessions</th>
              <th scope="col" className={cx(th, 'text-right')}>Typical session</th>
              {withColleagues && <th scope="col" className={cx(th, 'text-right border-l border-[#EAEAEA]')}>Colleagues&apos; typical</th>}
              {showProduced && <th scope="col" className={cx(th, 'text-right')}>Produced a file</th>}
              {withColleagues && <th scope="col" className={cx(th, 'text-right')}>{topTier} work</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.model} className="border-t border-[#F2F2F2]">
                <td className="px-3 py-1.5 text-[#0A0A0A]">{prettyModel(r.model)}</td>
                <td className={cx(td, 'text-right')}>{r.spendUsd === null ? <span className="text-[#B54708]">Not priced</span> : r.spendUsd > 0 ? <>{money(r.spendUsd)} <span className="text-[#8F8F8F]">{pct(r.spendShare)}</span></> : 'not measured'}</td>
                <td className={cx(td, 'text-right')}>{r.you?.sessions ?? 0}</td>
                <td className={cx(td, 'text-right')}>{r.you ? money(r.you.typicalSessionUsd) : 'not measured'}</td>
                {withColleagues && (
                  <td className={cx(td, 'text-right border-l border-[#EAEAEA]')}>
                    {r.colleagues ? <>{money(r.colleagues.typicalSessionUsd)} <span className="text-[#8F8F8F]">({r.colleagues.people} people, {r.colleagues.sessions} sessions)</span></> : <span className="text-[#B3B3B3]">too few</span>}
                  </td>
                )}
                {showProduced && <td className={cx(td, 'text-right')}>{rate(r.colleagues?.producedRate)}</td>}
                {withColleagues && <td className={cx(td, 'text-right')}>{rate(r.colleagues?.deepRate)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 text-[12px] text-[#8F8F8F] leading-4">
        Spend is {inSentence(name)}&apos;s for the month. A session counts under the model that carried most of its cost.
        {withColleagues
          ? ' Colleague columns cover models three or more colleagues used for this work; rates need five sessions to show, and a model is only suggested with 20 or more. Command Centre doesn’t judge answer quality.'
          : ''}
      </p>
    </div>
  );
}

/** Model split for one kind of work, coloured like FinOps (one colour per model). */
function SplitBar({ w, modelOrder }: { w: WorkRow; modelOrder: string[] }) {
  const priced = w.models.filter(m => (m.spendUsd ?? 0) > 0);
  const total = priced.reduce((a, m) => a + (m.spendUsd ?? 0), 0);
  if (total <= 0) return <div className="h-2 rounded-full bg-[#F2F2F2]" />;
  return (
    <div className="flex h-2 rounded-full overflow-hidden gap-px bg-[#F2F2F2]" title={priced.map(m => `${prettyModel(m.model)} ${pct((m.spendUsd ?? 0) / total)}`).join(' · ')}>
      {priced.map(m => (
        <div key={m.model} style={{ width: `${((m.spendUsd ?? 0) / total) * 100}%`, backgroundColor: shadeForModel(m.model, modelOrder) }} />
      ))}
    </div>
  );
}

/** Everything today's per-kind card showed, inside an opened row of "Where the money goes". */
export function WorkDetail({ w, name, when, peerDays, modelOrder }: { w: WorkRow; name: string; when: string; peerDays: number; modelOrder: string[] }) {
  const topTier = useTierNames(w.surface).t3.toLowerCase();
  const facts: string[] = [sessionsFact(w)];
  if (w.typicalSessionUsd !== null) facts.push(`typical session ${money(w.typicalSessionUsd)}`);
  if (w.peer?.typicalSessionUsd != null) facts.push(`colleagues' typical ${money(w.peer.typicalSessionUsd)} (${w.peer.users} people)`);
  const outcome: string[] = [];
  if (w.produced) outcome.push(`${w.produced.produced} of ${w.produced.measured} sessions produced a file or artifact`);
  if (w.commits !== null) outcome.push(`${w.commits} commit${w.commits === 1 ? '' : 's'}`);
  if (w.workKey) outcome.push(`${w.deepSessions} ${topTier} session${w.deepSessions === 1 ? '' : 's'}`);
  const tooFew = w.workKey && (!w.peer || w.peer.typicalSessionUsd === null);
  const splitModels = modelsByLabel(modelOrder).filter(m => w.models.some(r => (r.spendUsd ?? 0) > 0 && prettyModel(r.model) === prettyModel(m)));

  return (
    <div className="flex flex-col gap-2.5 pl-[18px]">
      {w.definition && w.definition.toLowerCase() !== w.label.toLowerCase() && <p className="m-0 text-[13px] text-[#8F8F8F]">Covers: {displayDefinition(w.definition)}</p>}
      <div className="flex flex-col gap-0.5">
        <p className="m-0 text-[13px] text-[#666666] tabular-nums">{facts.join(' · ')}</p>
        {outcome.length > 0 && <p className="m-0 text-[13px] text-[#666666] tabular-nums">{outcome.join(' · ')}</p>}
      </div>
      {w.models.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <SubHead>Model split</SubHead>
          <SplitBar w={w} modelOrder={modelOrder} />
          {splitModels.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#8F8F8F]">
              {splitModels.map(m => (
                <span key={m} className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2 rounded-full" style={{ backgroundColor: shadeForModel(m, modelOrder) }} />
                  {prettyModel(m)}
                </span>
              ))}
              <span>most expensive first</span>
            </div>
          )}
        </div>
      )}
      {hasBreakdown(w.split) && (
        <div className="flex flex-col gap-0.5">
          <span className="text-[13px] font-medium text-[#0A0A0A]">Where it went</span>
          <WhereMoneyWent s={w.split} />
        </div>
      )}
      {w.models.length > 0
        ? <ModelTable rows={w.models} name={name} surface={w.surface} />
        : w.topModel && <p className="m-0 text-[13px] text-[#666666]">{pct(w.topModel.share)} on {w.topModel.model}</p>}

      {w.routes.length > 0 ? (
        <div className="rounded-[6px] border border-[#C9DEE6] bg-[#F5F8FF] px-3.5 py-3 flex flex-col gap-2">
          <span className="text-[13px] font-semibold text-[#1F6F8B]">
            {w.routes.length} better route{w.routes.length === 1 ? '' : 's'}
          </span>
          {w.routes.map((r, i) => (
            <div key={i} className="flex items-start gap-2.5 text-[14px] leading-5 text-[#0A0A0A]">
              <span className="mt-0.5 shrink-0"><Tag tone="measured">{routeKind(r)}</Tag></span>
              <RouteText r={r} name={name} surface={w.surface} when={when} />
            </div>
          ))}
        </div>
      ) : w.workKey ? (
        <p className="m-0 text-[13px] text-[#8F8F8F]">
          {tooFew
            ? `Too few colleagues did this kind of work in the last ${peerDays} days to compare.`
            : w.share < MIN_WORK_SHARE_FOR_ROUTES
              ? `Routes are suggested on work that's at least ${pct(MIN_WORK_SHARE_FOR_ROUTES)} of ${inSentence(name)}'s spend.`
              : "Colleagues doing this work don't show a different route."}
        </p>
      ) : null}
    </div>
  );
}
