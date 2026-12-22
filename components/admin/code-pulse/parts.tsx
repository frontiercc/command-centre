// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// What the panels of the Developer Pulse admin page share.
import type { ReactNode } from 'react';
import { cx } from '@/components/precision/ui';

/** Figures inside a panel, joined by hairline dividers (a Strip without its own border). */
export function PanelFigures({ children, cols }: { children: ReactNode; cols: 2 | 3 }) {
  return (
    <div className={cx('grid grid-cols-1', cols === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3',
      '[&>*]:border-[#F2F2F2] [&>*+*]:border-t sm:[&>*+*]:border-t-0 sm:[&>*+*]:border-l')}>
      {children}
    </div>
  );
}

/** Footer row of a settings panel: the save button and anything beside it. */
export function PanelActions({ children }: { children: ReactNode }) {
  return <div className="px-4 py-3 border-t border-[#F2F2F2] flex items-center gap-3 flex-wrap">{children}</div>;
}

export const inlineCode = 'font-mono text-[12px] bg-[#F2F2F2] px-1 rounded-[6px]';
