// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Scheduled tasks and what they cost.
import { prettyModel } from '@/components/finance/ModelEfficiencySection';
import { money, pct } from '@/components/spend-review/shared';
import { LONG_PROMPTS_COST } from '@/lib/finance/spend-review-format';
import { Panel } from '@/components/precision/ui';
import type { ScheduledTask } from '@/components/finance/spend-review/types';
import { SurfacePill } from '@/components/finance/spend-review/names';

/** Scheduled tasks run unattended, so a costly model on routine work is easy to miss. */
export function ScheduledTasks({ tasks, isCurrentMonth }: { tasks: ScheduledTask[]; isCurrentMonth: boolean }) {
  const when = isCurrentMonth ? 'this month' : 'in the month';
  return (
    <Panel title="Scheduled tasks" subtitle="Sessions started by a scheduled task, which run unattended" flush>
      {tasks.map(t => (
        <div key={t.surface + t.name} className="px-4 py-3 border-t border-[#F2F2F2] first:border-t-0 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[14px] font-semibold text-[#0A0A0A] truncate">{t.name}</span>
            <SurfacePill surface={t.surface} />
            <span className="ml-auto text-[14px] font-semibold text-[#0A0A0A] tabular-nums shrink-0">{t.spendUsd === 0 && t.mainModel === null ? 'Not priced' : money(t.spendUsd)}</span>
          </div>
          <p className="m-0 text-[13px] text-[#666666] tabular-nums">
            {t.runs} run{t.runs === 1 ? '' : 's'} on {t.days} day{t.days === 1 ? '' : 's'} {when}{t.mainModel ? ` · largest share on ${prettyModel(t.mainModel)}` : ''}
          </p>
          {t.cheaperFamilies.length > 0 && t.costlyModel && (
            <div className="rounded-[6px] bg-[#FAFAFA] border border-[#EAEAEA] px-3.5 py-2.5 text-[14px] leading-5 text-[#0A0A0A]">
              <span className="font-semibold">Try a cheaper model.</span> This task runs unattended, and {t.costlyShare >= 0.995 && t.mainModel === t.costlyModel ? `all of its cost ${when} ran on ${prettyModel(t.costlyModel)}` : `${pct(t.costlyShare)} of its cost ${when} ran on pricier models, mainly ${prettyModel(t.costlyModel)}`}. Worth a trial on {t.cheaperFamilies.join(' or ')}: check the results, which are not checked here.{t.cheaperFamilies.includes('Haiku') && ` On Claude Haiku 5.5, ${LONG_PROMPTS_COST}.`}
            </div>
          )}
        </div>
      ))}
    </Panel>
  );
}
