// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// How many people have a better route for their work, from Spend Review.
import Link from 'next/link';
import { Panel, B, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { estimateTag } from './parts';

export default function WhereToSave({ peopleWithRoutes, period }: { peopleWithRoutes: number | null | 'failed'; period: string }) {
  return typeof peopleWithRoutes === 'number' ? (
    <Panel
      title="Where to save"
      badge={estimateTag}
      right={<Link href={`/finops/spend-review?period=${encodeURIComponent(period)}`} className={B.link}>Open Spend Review</Link>}
    >
      <p className="m-0 text-[13px] leading-5 text-[#333333]">
        {peopleWithRoutes === 0
          ? 'No one has a better route for their work yet: no skill, connector or model colleagues use for the same work.'
          : `${peopleWithRoutes} ${peopleWithRoutes === 1 ? 'person has' : 'people have'} a better route for their work: a skill, connector or model colleagues use for the same work.`}
      </p>
    </Panel>
  ) : peopleWithRoutes === 'failed' ? <Panel title="Where to save" badge={estimateTag}><Muted>{LOAD_FAILED}</Muted></Panel> : null;
}
