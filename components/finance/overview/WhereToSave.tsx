// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// How many people could spend less on their work, from Spend Review. Moves to a dearer model are not counted.
import Link from 'next/link';
import { Panel, B, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { estimateTag } from './parts';

export default function WhereToSave({ people, period }: { people: number | null | 'failed'; period: string }) {
  return typeof people === 'number' ? (
    <Panel
      title="Where to save"
      badge={estimateTag}
      right={<Link href={`/finops/spend-review?period=${encodeURIComponent(period)}`} className={B.link}>Open Spend Review</Link>}
    >
      <p className="m-0 text-[13px] leading-5 text-[#333333]">
        {people === 0
          ? 'Spend Review has no way for anyone to spend less yet.'
          : `${people} ${people === 1 ? 'person has' : 'people have'} something to try that could cost less: a cheaper model, a skill or connector colleagues use for the same work, shorter conversations, or a cheaper model for a scheduled task. Some are untested, and Spend Review says which.`}
      </p>
    </Panel>
  ) : people === 'failed' ? <Panel title="Where to save" badge={estimateTag}><Muted>{LOAD_FAILED}</Muted></Panel> : null;
}
