// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Skill and connector uses by department.
import { Panel, PanelFoot, Muted } from '@/components/precision/ui';
import { num } from './board-helpers';
import type { DeptRow } from './board-types';

export default function DeptBreakdown({ rows }: { rows: DeptRow[] }) {
  if (!rows.length) return <Panel title="By department" subtitle="Skill and connector usage across your organisation"><Muted>No skill or connector uses by department yet.</Muted></Panel>;
  const max = rows[0]?.total_uses ?? 1;

  return (
    <Panel title="By department" subtitle="Skill and connector usage across your organisation" flush>
      {rows.map(r => {
        const skillPct  = r.total_uses > 0 ? Math.round((r.skill_uses / r.total_uses) * 100) : 0;
        const barPct    = Math.round((r.total_uses / max) * 100);
        return (
          <div key={r.department} className="px-4 py-2.5 border-t border-[#F2F2F2] first:border-t-0 flex flex-col gap-1.5">
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[14px] font-medium text-[#0A0A0A] truncate">{r.department}</span>
              <span className="text-[13px] text-[#8F8F8F] tabular-nums truncate">
                {num(r.skill_uses)} skill {r.skill_uses === 1 ? 'use' : 'uses'} · {num(r.connector_uses)} connector {r.connector_uses === 1 ? 'use' : 'uses'} · {num(r.user_count)} {r.user_count === 1 ? 'person' : 'people'}
              </span>
              <span className="ml-auto text-[13px] font-medium text-[#0A0A0A] tabular-nums shrink-0">{r.total_uses.toLocaleString()}</span>
            </div>
            {/* Split bar: blue = skills, grey = connectors, scaled to the busiest department */}
            <div className="w-full h-1.5 rounded-full bg-[#F2F2F2] overflow-hidden">
              <div className="h-full flex gap-px" style={{ width: `${barPct}%` }}>
                <div className="h-full bg-[#1F6F8B]" style={{ width: `${skillPct}%` }} />
                <div className="h-full bg-[#B3B3B3] flex-1" />
              </div>
            </div>
          </div>
        );
      })}
      <PanelFoot>
        <span className="inline-flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#1F6F8B]" aria-hidden="true" />Skills</span>
          <span className="inline-flex items-center gap-1.5"><span className="w-2 h-2 rounded-full bg-[#B3B3B3]" aria-hidden="true" />Connectors</span>
        </span>
      </PanelFoot>
    </Panel>
  );
}
