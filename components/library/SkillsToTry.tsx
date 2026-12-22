// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Skills the viewer's teammates use and the viewer has not.
import { useState } from 'react';
import Link from 'next/link';
import { Panel, Muted } from '@/components/precision/ui';
import { fmt, num } from './board-helpers';
import { InstallButton, InstallPanel } from './InstallGuide';
import type { LibraryEntry, SkillToTry } from './board-types';

export default function SkillsToTry({ skills }: { skills: SkillToTry[] }) {
  const [openId, setOpenId] = useState<number | null>(null);

  if (!skills.length) return (
    <Panel title="Skills to try">
      <Muted>You&apos;ve tried everything your organisation uses.</Muted>
    </Panel>
  );

  // Build a LibraryEntry-compatible stub for InstallPanel
  function toEntry(s: SkillToTry): LibraryEntry {
    return { id: s.id, name: s.name, type: s.type as 'skill' | 'connector', surface: 'cowork', source: 'org', description: s.description, install_guide: s.install_guide, source_url: null, author_name: null, is_published: 1, invocation_count: s.invocation_count, user_count: s.user_count, vote_count: 0, user_voted: 0, week_count: 0, trend_pct: 0 };
  }

  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] min-w-0" onClick={() => setOpenId(null)}>
      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap px-4 py-3 border-b border-[#EAEAEA]">
        <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A] leading-5">Skills to try</h2>
        <span className="text-[13px] text-[#8F8F8F]">Your teammates use these; you haven&apos;t yet</span>
      </div>
      {skills.map(s => (
        <div
          key={s.id}
          className="flex items-center gap-2.5 px-4 py-2.5 border-t border-[#F2F2F2] first:border-t-0"
          onClick={ev => ev.stopPropagation()}
        >
          <Link href={`/library/${s.id}`} className="group min-w-0 flex-1 flex flex-col">
            <span className="font-mono text-[13px] font-medium text-[#0A0A0A] group-hover:underline truncate">{fmt(s.name)}</span>
            {s.description && <span className="text-[13px] text-[#8F8F8F] truncate">{s.description}</span>}
          </Link>
          <span className="text-[13px] text-[#8F8F8F] tabular-nums shrink-0">{num(s.user_count)} {s.user_count === 1 ? 'user' : 'users'}</span>
          <div className="relative shrink-0">
            <InstallButton
              eligible={!!s.install_guide}
              open={openId === s.id}
              onToggle={() => setOpenId(openId === s.id ? null : s.id)}
            />
            {openId === s.id && (
              <InstallPanel entry={toEntry(s)} align="right" onClose={() => setOpenId(null)} />
            )}
          </div>
        </div>
      ))}
    </section>
  );
}
