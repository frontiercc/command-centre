// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Spend for the month, split by product.
import { money, pct } from '@/components/spend-review/shared';
import { SURFACE_COLOR, PRODUCT_COLOR } from '@/lib/ui/chart-colours';
import type { Surface, Review } from '@/components/finance/spend-review/types';
import { useSurfaceName } from '@/components/finance/spend-review/names';

/** A product's colour on the spend bar, as on the Spend Review list and FinOps. */
const PRODUCT_BAR: Record<Surface, string> = {
  cowork: SURFACE_COLOR.cowork,
  code: SURFACE_COLOR.code,
  chatgpt: PRODUCT_COLOR.chatgpt_chat,
  codex: PRODUCT_COLOR.codex,
};

/** Measured spend with a thin bar split by product, and each product's amount under it. */
export function SpendFigure({ data, products }: { data: Review; products: { surface: Surface; usd: number }[] }) {
  const sn = useSurfaceName();
  const notPriced = data.notPriced ?? [];
  const amount = (p: { surface: Surface; usd: number }) => (notPriced.includes(p.surface) ? 'not priced' : money(p.usd));
  const sum = products.reduce((a, p) => a + Math.max(0, p.usd), 0);
  const share = (usd: number) => (data.totals.totalUsd > 0 ? `${pct(usd / data.totals.totalUsd)} of spend` : null);
  const split = products.map(p => [sn(p.surface), amount(p), share(p.usd)].filter(Boolean).join(' ')).join(' · ');
  return (
    <div className="p-4 flex flex-col gap-1.5 min-w-0">
      <span className="text-[13px] text-[#666666]">
        Measured spend <span className="text-[#8F8F8F]">· {data.isCurrentMonth ? 'month to date' : 'whole month'}</span>
      </span>
      <span className="text-[24px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[#1F6F8B]">{data.totals.totalUsd === 0 && notPriced.length > 0 ? 'Not priced' : money(data.totals.totalUsd)}</span>
      {sum > 0 && (
        <div className="flex h-1.5 rounded-full overflow-hidden gap-px bg-[#F2F2F2]" role="img" aria-label={split} title={split}>
          {products.filter(p => p.usd > 0).map(p => (
            <div key={p.surface} style={{ width: `${(p.usd / sum) * 100}%`, backgroundColor: PRODUCT_BAR[p.surface] }} />
          ))}
        </div>
      )}
      <span className="flex flex-wrap gap-x-1.5 gap-y-0.5 text-[13px] text-[#8F8F8F] tabular-nums">
        {products.map((p, i) => (
          <span key={p.surface} className="inline-flex items-center gap-1.5" title={share(p.usd) ?? undefined}>
            {i > 0 && <span aria-hidden="true">·</span>}
            <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: PRODUCT_BAR[p.surface] }} />
            {sn(p.surface)} {amount(p)}
          </span>
        ))}
      </span>
    </div>
  );
}
