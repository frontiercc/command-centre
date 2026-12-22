// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// One session in the list, with its prompts when opened.
import { Fragment, useState } from 'react';
import { spansDays } from '@/lib/finance/spend-review-format';
import { money, ukDate, duration } from '@/components/spend-review/shared';
import { B, Notice, Muted, cx } from '@/components/precision/ui';
import { tierList } from '@/lib/pulse/tier-names';
import type { Session } from '@/components/finance/spend-review/types';
import { useTierNames, SurfacePill } from '@/components/finance/spend-review/names';

export function SessionRow({ s, userId, canSeePrompts }: { s: Session; userId: string; canSeePrompts: boolean }) {
  const [open, setOpen] = useState(false);
  const [prompts, setPrompts] = useState<{ id: string; occurredAt: number; text: string }[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const tiers = tierList(useTierNames(s.surface));
  const tierName = s.tier !== null && s.tier >= 1 && s.tier <= 3 ? tiers[s.tier - 1] : null;

  function loadPrompts() {
    setLoading(true);
    setErr(null);
    fetch(`/api/finance/spend-review/${encodeURIComponent(userId)}/sessions/${encodeURIComponent(s.sessionId)}`)
      .then(async r => {
        if (!r.ok) {
          const body = r.status === 403 ? await r.json().catch(() => null) : null;
          throw new Error(body?.error === 'no_department'
            ? 'Your account has no department yet, so prompts are hidden. Ask an admin to set your department.'
            : r.status === 403 ? 'Prompts are visible to admins and managers.' : 'Could not load prompts.');
        }
        return r.json();
      })
      .then(d => setPrompts(d.prompts))
      .catch(e => setErr(e.message))
      .finally(() => setLoading(false));
  }

  const detail: [string, string][] = [];
  if (s.models.length) detail.push(['Models', s.models.join(', ')]);
  if (s.skills.length) detail.push(['Skills', s.skills.join(', ')]);
  if (s.subagents?.length) detail.push(['Subagents', s.subagents.join(', ')]);
  if (s.connectors.length) detail.push(['Connectors', s.connectors.join(', ')]);
  if (s.outputs.length) detail.push(['Files produced', s.outputs.join(', ')]);
  if (s.producedOutput === false && !s.outputs.length) detail.push(['Files produced', 'None']);
  if (s.commits !== null) detail.push(['Commits', String(s.commits)]);

  return (
    <div className="border-t border-[#F2F2F2] first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center gap-4 px-4 py-2.5 text-left hover:bg-[#FAFAFA]"
      >
        <span className="flex-1 min-w-0 flex flex-col gap-0.5">
          <span className="flex items-center gap-2 flex-wrap min-w-0">
            <span className="text-[14px] font-medium text-[#0A0A0A] tabular-nums">{spansDays(s.startedAt, s.endedAt) ? `${ukDate(s.startedAt)} to ${ukDate(s.endedAt)}` : ukDate(s.startedAt)}</span>
            <SurfacePill surface={s.surface} />
            <span className="text-[14px] text-[#4D4D4D] truncate">{s.scheduledTask ? `Scheduled task: ${s.scheduledTask} · ` : ''}{s.workLabel}{tierName ? ` · ${tierName}` : ''}</span>
          </span>
          <span className="text-[13px] text-[#8F8F8F] tabular-nums">
            {duration(s.activeSecs)} active · {s.prompts === null ? 'prompts not measured' : `${s.prompts} prompt${s.prompts === 1 ? '' : 's'}`} · {s.actions === null ? 'actions not measured' : `${s.actions} action${s.actions === 1 ? '' : 's'}`}
          </span>
        </span>
        <span className="text-right shrink-0">
          <span className="block text-[14px] font-medium text-[#0A0A0A] tabular-nums">{s.spendUsd === null ? 'Not priced' : money(s.spendUsd)}</span>
          {s.hasUnpriced && s.spendUsd !== null && <span className="block text-[12px] text-[#B54708]">Part not priced</span>}
        </span>
        <span className="w-12 text-right text-[13px] text-[#1F6F8B] shrink-0">{open ? 'Hide' : 'Details'}</span>
      </button>
      {open && (
        <div className="px-4 pb-3.5 flex flex-col gap-2.5">
          {detail.length > 0 && (
            <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              {detail.map(([k, v]) => (<Fragment key={k}><dt className="text-[#8F8F8F]">{k}</dt><dd className="m-0 text-[#0A0A0A] break-words">{v}</dd></Fragment>))}
            </dl>
          )}
          {canSeePrompts && prompts === null && (
            <button type="button" onClick={loadPrompts} disabled={loading} className={cx(B.secondary, 'self-start')}>
              {loading ? 'Loading prompts…' : 'Show prompts'}
            </button>
          )}
          {err && <Notice tone="error">{err}</Notice>}
          {prompts && (
            prompts.length === 0
              ? <Muted>No prompts stored for this session.</Muted>
              : <ol className="m-0 p-0 list-none flex flex-col gap-2">
                  {prompts.map(p => (
                    <li key={p.id} className="text-[13px] bg-[#FAFAFA] border border-[#F2F2F2] rounded-[6px] px-3 py-2">
                      <p className="m-0 text-[12px] text-[#8F8F8F] mb-1">{new Date(p.occurredAt * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
                      <p className="m-0 whitespace-pre-wrap text-[#0A0A0A]">{p.text}</p>
                    </li>
                  ))}
                </ol>
          )}
        </div>
      )}
    </div>
  );
}
