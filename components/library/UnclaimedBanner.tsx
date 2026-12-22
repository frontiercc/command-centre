// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Heroicons (MIT); see THIRD-PARTY-NOTICES.md.

'use client';

// The banner that says how many skills and connectors have no owner.
import { Notice } from '@/components/precision/ui';
import { num } from './board-helpers';
import { ICON, LineIcon } from './board-parts';

export default function UnclaimedBanner({ count, inUse, onDismiss, onClaim }: { count: number; inUse: number; onDismiss: () => void; onClaim: () => void }) {
  if (count === 0) return null;
  return (
    <Notice
      tone="info"
      title={
        <>
          <LineIcon d={ICON.flag} className="inline-block align-[-2px] mr-1.5" />
          {/* The same count as the Unclaimed filter, with how many of them are in use. */}
          {count === 1
            ? `1 skill or connector has no owner${inUse === 1 ? ', and it is in use' : ''}.`
            : `${num(count)} skills and connectors have no owner, ${num(inUse)} of them in use.`}
        </>
      }
      action={
        <span className="flex items-center gap-3">
          <button
            type="button"
            className="text-[14px] font-medium text-[#1F6F8B] hover:underline"
            onClick={() => { onClaim(); onDismiss(); }}
          >
            Claim one
          </button>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="text-[#8F8F8F] hover:text-[#0A0A0A]"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </span>
      }
    >
      {count === 1
        ? 'This is in use across your organisation but nobody has claimed it yet. Be the first: add a description and own it.'
        : 'These are in use across your organisation but nobody has claimed them yet. Be the first: add a description and own it.'}
    </Notice>
  );
}
