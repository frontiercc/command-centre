// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// A section that opens and closes, and its arrow.
import type { ReactNode } from 'react';
import { cx } from '@/components/precision/ui';

export function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className={cx('mt-1 shrink-0 text-[#8F8F8F] transition-transform', open && 'rotate-90')}>
      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** A section that starts folded: the header opens and closes it. */
export function Fold({ title, caption, open, onOpenChange, children }: {
  title: ReactNode; caption?: ReactNode; children: ReactNode;
  /** Held by the page, so the section stays open while another month loads. */
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] min-w-0 overflow-hidden">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className="w-full flex items-start gap-2 px-4 py-3 text-left hover:bg-[#FAFAFA]"
      >
        <Chevron open={open} />
        <span className="flex items-baseline gap-x-3 gap-y-1 flex-wrap min-w-0">
          <span className="text-[14px] font-semibold text-[#0A0A0A] leading-5">{title}</span>
          {caption && <span className="text-[13px] text-[#8F8F8F]">{caption}</span>}
        </span>
        <span className="ml-auto text-[13px] text-[#1F6F8B] shrink-0">{open ? 'Hide' : 'Show'}</span>
      </button>
      {open && children}
    </section>
  );
}
