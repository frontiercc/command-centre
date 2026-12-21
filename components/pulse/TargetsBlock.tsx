// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The targets an admin set (Admin → System) and whether this team or the organisation is on track
// against each (lib/pulse/targets-core.ts). Renders nothing when no target is set.

import { Pill } from '@/components/precision/ui';
import type { TargetRow } from '@/lib/pulse/targets-core';

const pct = (v: number) => `${Math.round(v * 100)}%`;

export default function TargetsBlock({ rows, title = 'Against your targets' }: { rows: TargetRow[] | null | undefined; title?: string }) {
  if (!rows || rows.length === 0) return null;
  return (
    <div>
      {title && <p className="m-0 mb-1 text-[13px] font-medium text-[#0A0A0A]">{title}</p>}
      {rows.map(r => (
        <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-3 items-center py-[3px] text-[13px]">
          <span className="text-[#333333] leading-4">{r.label}</span>
          <span className="tabular-nums text-[#333333] flex flex-col items-end leading-tight">
            <span>
              {r.value === null ? 'Not enough data' : pct(r.value)}
              <span className="text-[#8F8F8F]"> (target: {r.targetPct}% or {r.kind === 'floor' ? 'more' : 'less'})</span>
            </span>
            {r.split && <span className="text-[12px] text-[#8F8F8F]">{r.split.map(s => `${s.name} ${s.value === null ? 'not enough data' : pct(s.value)}`).join(' · ')}</span>}
          </span>
          {r.status === 'on_track' ? <Pill tone="good">On track</Pill> : r.status === 'behind' ? <Pill tone="warn">Behind</Pill> : <Pill tone="neutral">Not measured</Pill>}
        </div>
      ))}
    </div>
  );
}
