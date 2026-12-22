// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The person's Anthropic spend limit.
import { money, ukDate, LimitsNotice, LimitBar } from '@/components/spend-review/shared';
import { Panel, PanelFoot, Tag, Notice } from '@/components/precision/ui';
import type { Review } from '@/components/finance/spend-review/types';

export function AnthropicCard({ a, nearShare, email }: { a: Review['anthropic']; nearShare: number; email: string | null }) {
  if (a.status !== 'ok') return <LimitsNotice status={a.status} />;
  if (!a.matched || !a.limit) {
    return (
      <Notice tone="info">
        {email ? `No one with ${email} is in your Anthropic organisation, so there's no limit to show.` : "This person has no email on record, so their Anthropic limit can't be matched."}
      </Notice>
    );
  }
  const l = a.limit;
  return (
    <Panel
      title="Anthropic spend limit, this month"
      badge={<Tag tone="measured">Reported by Anthropic</Tag>}
      right={a.pendingRequestAt && <Tag tone="warn">Asked for more usage on {ukDate(a.pendingRequestAt)}</Tag>}
      flush
    >
      <div className="px-4 py-3 flex items-end gap-6 flex-wrap">
        <div>
          <p className="m-0 text-[24px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[#0A0A0A]">{money(l.spend, l.currency)}</p>
          <p className="m-0 mt-1 text-[13px] text-[#8F8F8F] tabular-nums">spent of {l.limit === null ? 'no limit' : money(l.limit, l.currency)}</p>
        </div>
        <div className="flex-1 min-w-[200px] pb-1"><LimitBar share={l.shareUsed} nearShare={nearShare} /></div>
        <p className="m-0 text-[13px] text-[#666666] pb-1">{l.source}</p>
      </div>
      <PanelFoot>
        Covers every surface, including Chat, so it can differ from Command Centre&apos;s measured figure below.
        {a.pendingRequestAt && ' Approve or deny the request in claude.ai Organisation settings.'}
      </PanelFoot>
    </Panel>
  );
}
