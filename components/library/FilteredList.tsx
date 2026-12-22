// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Board's results when a search or filter is on.
import Link from 'next/link';
import { Panel, Tag, Muted } from '@/components/precision/ui';
import { fmt, num, openaiOnBoard, readWriteLine } from './board-helpers';
import { ProductTags, SMALL_BTN, VoteButton } from './board-parts';
import type { LibraryEntry } from './board-types';

export default function FilteredList({ entries, onVote }: { entries: LibraryEntry[]; onVote: (id: number) => void }) {
  const showProducts = openaiOnBoard(entries);
  return (
    <Panel title="Results" subtitle={<span className="tabular-nums">{entries.length}</span>} flush>
      {entries.length === 0 ? (
        <div className="p-4"><Muted>No results found.</Muted></div>
      ) : (
        entries.map(e => {
          const isUnclaimed = e.is_published === 0;
          const rw = e.type === 'connector' ? readWriteLine(e) : null;
          return (
            <div key={e.id} className="flex items-start gap-3 px-4 py-2.5 border-t border-[#F2F2F2] first:border-t-0 hover:bg-[#FAFAFA]">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <Link href={`/library/${e.id}`} className="font-mono text-[13px] font-medium text-[#0A0A0A] hover:underline truncate">{fmt(e.name)}</Link>
                  <Tag>{e.type}</Tag>
                  <ProductTags e={e} show={showProducts} />
                  {e.source === 'anthropic' && <Tag>Anthropic</Tag>}
                  {isUnclaimed && <Tag>Unclaimed</Tag>}
                </div>
                {e.description && <p className="m-0 mt-0.5 text-[#666666] truncate">{e.description}</p>}
                {rw && <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F] tabular-nums truncate">{rw}</p>}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[13px] text-[#666666] tabular-nums whitespace-nowrap">
                  {num(e.invocation_count)}× · {num(e.user_count)} {e.user_count === 1 ? 'user' : 'users'}
                </span>
                {isUnclaimed ? (
                  <Link
                    href={`/library/submit?name=${encodeURIComponent(e.name)}&type=${e.type}`}
                    className={SMALL_BTN}
                  >
                    Claim
                  </Link>
                ) : (
                  <VoteButton voted={!!e.user_voted} count={e.vote_count} onClick={() => onVote(e.id)} />
                )}
              </div>
            </div>
          );
        })
      )}
    </Panel>
  );
}
