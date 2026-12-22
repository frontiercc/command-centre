// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Heroicons (MIT); see THIRD-PARTY-NOTICES.md.

'use client';

// The Install button and the guide that opens under it.
import { useState } from 'react';
import { cx } from '@/components/precision/ui';
import { ICON, LineIcon, SMALL_BTN } from './board-parts';
import type { LibraryEntry } from './board-types';

export function InstallButton({ eligible, open, onToggle }: { eligible: boolean; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      title={eligible ? 'Install this skill' : 'Install guide needed'}
      className={cx(SMALL_BTN, !eligible && '!text-[#8F8F8F]')}
    >
      <LineIcon d={ICON.download} size={12} />
      Install
    </button>
  );
}

export function InstallPanel({ entry, onClose, align = 'left' }: { entry: LibraryEntry; onClose: () => void; align?: 'left' | 'right' }) {
  const [copied, setCopied] = useState(false);
  const eligible = entry.is_published === 1 && !!entry.install_guide;

  const copyGuide = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await navigator.clipboard.writeText(entry.install_guide ?? '').catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div
      className={cx('absolute top-full mt-1.5 w-64 bg-white border border-[#EAEAEA] rounded-[14px] shadow-[0_4px_16px_rgba(0,0,0,0.08)] p-3 z-50 text-left whitespace-normal',
        align === 'right' ? 'right-0' : 'left-0')}
      onClick={e => e.stopPropagation()}
    >
      <div className="flex items-center justify-between mb-2">
        <p className="m-0 text-[13px] font-medium text-[#0A0A0A]">Install guide</p>
        <button type="button" onClick={onClose} aria-label="Close install guide" className="text-[#8F8F8F] hover:text-[#0A0A0A]">
          <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      {eligible ? (
        <div className="flex items-start gap-1.5 bg-[#FAFAFA] border border-[#EAEAEA] rounded-[10px] px-2 py-1.5">
          <p className="m-0 text-[13px] text-[#0A0A0A] whitespace-pre-wrap flex-1">{entry.install_guide}</p>
          <button
            type="button"
            onClick={copyGuide}
            aria-label={copied ? 'Copied' : 'Copy install guide'}
            className={cx('shrink-0', copied ? 'text-[#1A7F37]' : 'text-[#8F8F8F] hover:text-[#0A0A0A]')}
          >
            {copied
              ? <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
              : <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" d="M15.666 3.888A2.25 2.25 0 0013.5 2.25h-3c-1.03 0-1.9.693-2.166 1.638m7.332 0c.055.194.084.4.084.612v0a.75.75 0 01-.75.75H9a.75.75 0 01-.75-.75v0c0-.212.03-.418.084-.612m7.332 0c.646.049 1.288.11 1.927.184 1.1.128 1.907 1.077 1.907 2.185V19.5a2.25 2.25 0 01-2.25 2.25H6.75A2.25 2.25 0 014.5 19.5V6.637c0-1.108.806-2.057 1.907-2.185a48.208 48.208 0 011.927-.184" /></svg>
            }
          </button>
        </div>
      ) : (
        <p className="m-0 text-[13px] text-[#8F8F8F]">
          {entry.is_published === 1 ? 'No install guide yet. Edit this entry to add one.' : 'Claim this entry and add an install guide before it can be installed.'}
        </p>
      )}
    </div>
  );
}
