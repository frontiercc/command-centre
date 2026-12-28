// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The four figures at the top of FinOps: spend, pace, unallocated and what caching saved.
import Link from 'next/link';
import { Strip, Figure, B, Muted } from '@/components/precision/ui';
import { projectionShown } from '@/components/finance/FinopsCharts';
import { MIN_PROJECTION_DAYS } from '@/lib/finance/finops-projection';
import { peopleIn, unmatchedUsd } from '@/lib/finance/unmatched';
import { fmtUsd, fmtUsd0, missingProducts, paceVsPrior, priorMonthName } from './helpers';
import { estimateTag } from './parts';
import type { ChargebackReport } from './types';

export default function HeadlineFigures({ report, period, isAdmin, openai, openaiOnly }: {
  report: ChargebackReport;
  period: string;
  isAdmin: boolean;
  openai: boolean;
  openaiOnly: boolean;
}) {
  // On pace for: the projection card's own figure and cases.
  const projection = report.monthToDate ? report.projection ?? null : null;
  const pace = projection && projection.daysElapsed >= MIN_PROJECTION_DAYS
    ? projectionShown(projection, report.projectionByVendor ?? null, openaiOnly)
    : null;
  const paceWords = paceVsPrior(report.insight?.facts.projection?.vsPriorPct, priorMonthName(period));
  const notShown = (text: string) => <span className="text-[14px] font-normal tracking-normal text-[#8F8F8F]">{text}</span>;

  const missing = missingProducts(report);
  const unallocatedPeople = peopleIn(report.unallocated.users);
  const noPersonUsd = unmatchedUsd(report.unallocated.users);

  return (
    <>
    <Strip cols={4}>
      <Figure
        label={report.monthToDate ? 'Spend so far' : 'Spend'}
        value={fmtUsd0(report.grandTotalUsd)}
        tone="measured"
        sub={missing ? <span className="text-[#B54708]">Incomplete: without {missing}</span> : openai && !openaiOnly && report.vendors
          ? `Claude ${fmtUsd0(report.vendors.claudeUsd)} · ChatGPT and Codex ${fmtUsd0(report.vendors.openaiUsd)}`
          : undefined}
      />
      <Figure
        label={<span className="inline-flex items-center gap-2">On pace for {estimateTag}</span>}
        value={pace ? fmtUsd0(pace.totalUsd) : notShown('Not projected')}
        tone="judged"
        sub={missing
          ? 'Not projected from incomplete spend.'
          : !projection
          ? 'Only shown for the current, in-progress month.'
          : !pace
            ? `Too early in the month to project. Day ${projection.daysElapsed} of ${projection.daysInMonth}.`
            : paceWords ?? `Day ${projection.daysElapsed} of ${projection.daysInMonth}`}
      />
      <Figure
        label="Unallocated"
        value={fmtUsd0(report.unallocated.totalUsd)}
        tone="measured"
        sub={
          <>
            {unallocatedPeople === 0
              ? 'Everyone has a department'
              : `${unallocatedPeople} ${unallocatedPeople === 1 ? 'person' : 'people'} with no department`}
            {isAdmin && unallocatedPeople > 0 && (
              <>{' · '}<Link href="/admin/users" className={B.link}>Assign</Link></>
            )}
          </>
        }
      />
      <Figure
        label={<span className="inline-flex items-center gap-2">Caching saved {estimateTag}</span>}
        value={report.cacheSavingsUsd != null ? fmtUsd0(report.cacheSavingsUsd) : notShown('Not measured')}
        tone="judged"
        sub={report.cacheSavingsUsd != null ? 'what re-reading earlier conversation would have cost at full price, so it can be more than the spend' : undefined}
      />
    </Strip>
    {noPersonUsd > 0 && <Muted>{fmtUsd(noPersonUsd)} of the spend has no person on it, so it is in the total and in Unallocated, and in no one&apos;s figures.</Muted>}
    </>
  );
}
