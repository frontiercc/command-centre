// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Anthropic catalogue: official skills the organisation can install.
import { useState } from 'react';
import Link from 'next/link';
import { Panel, Tag, Muted, cx } from '@/components/precision/ui';
import { anthropicUsesLine } from './anthropic-uses';
import { fmt } from './board-helpers';
import { VoteButton } from './board-parts';
import { InstallButton, InstallPanel } from './InstallGuide';
import type { LibraryEntry } from './board-types';

export default function AnthropicCatalog({ entries, onVote }: { entries: LibraryEntry[]; onVote: (id: number) => void }) {
  const [openId, setOpenId] = useState<number | null>(null);
  if (!entries.length) return <Panel title="Explore from Anthropic"><Muted>No skills from Anthropic to show.</Muted></Panel>;
  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] min-w-0" onClick={() => setOpenId(null)}>
      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap px-4 py-3 border-b border-[#EAEAEA]">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A] leading-5">Explore from Anthropic</h2>
        <span className="text-[13px] text-[#8F8F8F]">Official skills you can install to extend what Claude can do across your organisation</span>
        <span className="ml-auto text-[13px] text-[#666666] tabular-nums">{entries.length} available</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-4">
        {entries.map(e => (
          <div
            key={e.id}
            className="flex flex-col gap-2 px-3.5 py-3 border border-[#EAEAEA] rounded-[14px] min-w-0"
            onClick={ev => ev.stopPropagation()}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Link href={`/library/${e.id}`} className="font-mono text-[13px] font-semibold text-[#0A0A0A] hover:underline truncate">{fmt(e.name)}</Link>
              <Tag>Anthropic</Tag>
            </span>
            {e.description && <span className="text-[14px] leading-5 text-[#4D4D4D] line-clamp-2">{e.description}</span>}
            <span className={cx('text-[13px] tabular-nums', e.invocation_count > 0 ? 'text-[#666666]' : 'text-[#8F8F8F]')}>{anthropicUsesLine(e)}</span>
            <span className="flex items-center gap-1.5 mt-auto">
              <span className="relative">
                <InstallButton
                  eligible={e.is_published === 1 && !!e.install_guide}
                  open={openId === e.id}
                  onToggle={() => setOpenId(openId === e.id ? null : e.id)}
                />
                {openId === e.id && <InstallPanel entry={e} onClose={() => setOpenId(null)} />}
              </span>
              <VoteButton voted={!!e.user_voted} count={e.vote_count} onClick={() => onVote(e.id)} />
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
