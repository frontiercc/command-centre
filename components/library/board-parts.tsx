// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Heroicons (MIT); see THIRD-PARTY-NOTICES.md.

'use client';

// The small pieces the Board's panels share: tags, icons, the upvote button and panel tabs.
import type { ReactNode } from 'react';
import { Tag, B, cx } from '@/components/precision/ui';
import type { LibraryEntry } from './board-types';

/**
 * The products an entry is used in, as tags. Shown only once ChatGPT or Codex
 * is on the Board, so a Claude-only Board looks as it always has.
 */
export function ProductTags({ e, show }: { e: LibraryEntry; show: boolean }) {
  if (!show || !e.products?.length) return null;
  return <>{e.products.map(p => <Tag key={p}>{p}</Tag>)}</>;
}

/** Small outline button used on list rows (Install, upvote, Claim). */
export const SMALL_BTN = cx(B.secondary, '!px-2 !py-0.5');
const VOTED_BTN = '!border-[#1F6F8B] !text-[#1F6F8B] !bg-[#EEF5F8]';

/** Line icon (24px grid, currentColor stroke): a single path via `d`, or shapes as children. */
export function LineIcon({ d, size = 14, className, children }: { d?: string; size?: 12 | 14; className?: string; children?: ReactNode }) {
  return (
    <svg aria-hidden="true" width={size} height={size} className={cx('shrink-0', className)} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
      {d ? <path d={d} /> : children}
    </svg>
  );
}

export const ICON = {
  plus: 'M12 4.5v15m7.5-7.5h-15',
  download: 'M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3',
  prev: 'M15.75 19.5L8.25 12l7.5-7.5',
  next: 'M8.25 4.5l7.5 7.5-7.5 7.5',
  flag: 'M3 3v1.5M3 21v-6m0 0l2.77-.693a9 9 0 016.208.682l.108.054a9 9 0 006.086.71l3.114-.732a48.524 48.524 0 01-.005-10.499l-3.11.732a9 9 0 01-6.085-.711l-.108-.054a9 9 0 00-6.208-.682L3 4.5M3 15V4.5',
};

function UpIcon() {
  return (
    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 15.75l7.5-7.5 7.5 7.5" />
    </svg>
  );
}

export function VoteButton({ voted, count, onClick }: { voted: boolean; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={voted}
      aria-label={voted ? `Remove upvote (${count})` : `Upvote (${count})`}
      className={cx(SMALL_BTN, voted && VOTED_BTN)}
    >
      <UpIcon />
      <span className="tabular-nums">{count}</span>
    </button>
  );
}

/**
 * Underline tabs that sit in a panel header and span its full width
 * (the kit's Tabs draw their own rule, which would sit inside the padding).
 */
export function PanelTabs<K extends string>({ tabs, value, onChange, label, right }: {
  tabs: Array<{ value: K; label: ReactNode }>;
  value: K;
  onChange: (v: K) => void;
  label: string;
  right?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-4 border-b border-[#EAEAEA]">
      <div role="tablist" aria-label={label} className="flex gap-5 overflow-x-auto -mb-px min-w-0">
        {tabs.map(t => {
          const on = t.value === value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onChange(t.value)}
              className={cx('text-[14px] py-2.5 border-b-2 whitespace-nowrap',
                on ? 'border-[#0A0A0A] text-[#0A0A0A] font-medium' : 'border-transparent text-[#666666] hover:text-[#0A0A0A]')}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {right && <div className="ml-auto shrink-0 text-[13px] text-[#8F8F8F]">{right}</div>}
    </div>
  );
}
