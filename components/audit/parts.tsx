// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The small pieces the Audit Log's detail pane is built from: bubbles, one-line markers, note boxes
// and headings.
import type { ReactNode } from 'react';
import { timeOf } from './events';

/** Conversation bubble. User: blue tint, assistant: white, tool and other: grey. */
export function Bubble({ kind, header, children }: { kind: 'user' | 'assistant' | 'tool'; header: ReactNode; children: ReactNode }) {
  const cls = {
    user: 'self-end ml-8 border-[#C9DEE6] bg-[#F5F8FF]',
    assistant: 'self-start mr-8 border-[#EAEAEA] bg-white',
    tool: 'self-start mr-8 border-[#EAEAEA] bg-[#FAFAFA]',
  }[kind];
  return (
    <div className={`max-w-[85%] w-fit min-w-0 border rounded-[14px] px-3 py-2.5 flex flex-col gap-1 ${cls}`}>
      <span className="text-[12px] text-[#666666]">{header}</span>
      {children}
    </div>
  );
}

/** One-line metadata marker in a thread (tool activity, assistant reply placeholder). */
export function MetaRow({ children, time, icon }: { children: ReactNode; time: number; icon?: string }) {
  return (
    <div className="rounded-[10px] px-3 py-1.5 text-[13px] bg-[#FAFAFA] border border-[#F2F2F2] flex items-center gap-2 text-[#8F8F8F]">
      {icon && <span className="text-[#B3B3B3] shrink-0" aria-hidden="true">{icon}</span>}
      <span className="min-w-0 truncate">{children}</span>
      <span className="ml-auto tabular-nums shrink-0">{timeOf(time)}</span>
    </div>
  );
}

export function FlaggedMark() {
  return <span className="text-[#B42318] font-medium"> · Flagged</span>;
}

export function FlagLine({ reason }: { reason: string }) {
  return <div className="mt-1 text-[13px] text-[#7A271A] bg-[#FFF5F4] border border-[#F3C0BB] rounded-[6px] px-2 py-1">{reason}</div>;
}

/** A bordered grey box: source notes, content preview, metadata. */
export function NoteBox({ children }: { children: ReactNode }) {
  return <div className="border border-[#EAEAEA] bg-[#FAFAFA] rounded-[10px] px-3 py-2.5 text-[13px] text-[#666666]">{children}</div>;
}

export function SectionHead({ title, count }: { title: string; count?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-[14px] font-semibold text-[#0A0A0A]">{title}</span>
      {count !== undefined && <span className="text-[13px] text-[#8F8F8F] tabular-nums">{count}</span>}
    </div>
  );
}

export function Mono({ children, title }: { children: ReactNode; title?: string }) {
  return <span title={title} className="font-mono text-[12px] text-[#4D4D4D] bg-white border border-[#EAEAEA] rounded-[6px] px-1.5 py-px break-all">{children}</span>;
}

/** Shown where text is withheld for the viewer's role (Admin → Roles). */
export function WithheldText() {
  return <span className="text-[13px] text-[#8F8F8F]">Prompt text not shown for your role</span>;
}
