// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The suggestions that lead the page, largest saving first.
import { pct } from '@/components/spend-review/shared';
import { Tag } from '@/components/precision/ui';
import { routeRank } from '@/lib/finance/spend-review-format';
import type { Route, WorkRow } from '@/components/finance/spend-review/types';
import { useSurfaceName } from '@/components/finance/spend-review/names';
import { routeKind, RouteText } from '@/components/finance/spend-review/RouteText';

interface RouteItem { w: WorkRow; r: Route; key: string }

/** Every route on the page, largest estimated saving first; routes without a saving keep the work order. */
export function routesBySaving(work: WorkRow[]): RouteItem[] {
  const saving = (r: Route) => (r.kind === 'model' && r.estSavingUsd !== null ? r.estSavingUsd : -1);
  const rank = (r: Route) => routeRank(r.kind === 'model' ? r : { kind: r.kind, estSavingUsd: null });
  // Proven saves first, then untested trials, each largest saving first; routes with no saving after.
  return work
    .flatMap(w => w.routes.map((r, i) => ({ w, r, key: `${w.key}-${i}` })))
    .sort((a, b) => rank(a.r) - rank(b.r) || saving(b.r) - saving(a.r));
}

/** The saving of the first route in that order: a proven save if there is one, else a trial. Null when none has a saving. */
export function largestSaving(items: RouteItem[]): number | null {
  const first = items.find(x => x.r.kind === 'model' && x.r.estSavingUsd !== null);
  return first && first.r.kind === 'model' ? first.r.estSavingUsd : null;
}

/** The better routes first, each with the kind of work and product it applies to. */
export function DoThis({ items, name, whose, when }: { items: RouteItem[]; name: string; whose: string; when: string }) {
  const sn = useSurfaceName();
  return (
    <section className="bg-white border border-[#C9DEE6] rounded-[14px] min-w-0 overflow-hidden">
      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap px-4 py-3 bg-[#F5F8FF] border-b border-[#C9DEE6]">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A] leading-5">Do this</h2>
        {items.length > 0 && (
          <span className="text-[13px] text-[#8F8F8F]">
            {items.length} better route{items.length === 1 ? '' : 's'}{items.length > 1 ? ', proven savings first' : ''}
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <p className="m-0 px-4 py-3 text-[14px] text-[#666666]">No better route waiting {when}.</p>
      ) : (
        items.map(({ w, r, key }) => (
          <div key={key} className="px-4 py-3 border-t border-[#EEF5F8] first:border-t-0 flex items-start gap-2.5 text-[14px] leading-5 text-[#0A0A0A]">
            <span className="mt-0.5 shrink-0"><Tag tone="measured">{routeKind(r)}</Tag></span>
            <span className="min-w-0">
              <span className="text-[#666666]">For {w.label} in {sn(w.surface)} ({pct(w.share)} of {whose} spend):</span>{' '}
              <RouteText r={r} name={name} surface={w.surface} when={when} />
            </span>
          </div>
        ))
      )}
    </section>
  );
}
