// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Heroicons (MIT); see THIRD-PARTY-NOTICES.md.

'use client';

// The Board's Highlights panel (was the Live Strip carousel).
import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Panel, Muted, cx } from '@/components/precision/ui';
import { fmt, num } from './board-helpers';
import { ICON, LineIcon, PanelTabs } from './board-parts';
import type { DeptPick, LibraryEntry, RecentEntry } from './board-types';

interface StripCard {
  id: number;
  name: string;
  type: string;
  description: string | null;
  install_guide?: string | null;
  badge: string;
  badgeTone: 'measured' | 'neutral';
  meta: string;
}

function HighlightCard({ card }: { card: StripCard }) {
  return (
    <Link
      href={`/library/${card.id}`}
      className="flex flex-col gap-1.5 px-3.5 py-3 border border-[#EAEAEA] rounded-[14px] text-[#0A0A0A] hover:border-[#DADADA] hover:bg-[#FAFAFA] min-w-0 h-full"
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className="font-mono text-[13px] font-semibold truncate">{fmt(card.name)}</span>
        <span className={cx('ml-auto text-[12px] font-medium tabular-nums whitespace-nowrap shrink-0',
          card.badgeTone === 'neutral' ? 'text-[#666666]' : 'text-[#1F6F8B]')}>
          {card.badge}
        </span>
      </span>
      {card.description && (
        <span className="text-[14px] leading-5 text-[#4D4D4D] line-clamp-2">{card.description}</span>
      )}
      <span className="text-[13px] text-[#8F8F8F] tabular-nums">{card.meta}</span>
    </Link>
  );
}

type SlideKey = 'hot' | 'new' | 'voted' | 'unclaimed' | 'dept';

/** Line icons for the highlight tabs (the old carousel's slide emoji). */
const SLIDE_ICON: Record<SlideKey, ReactNode> = {
  hot: <LineIcon d="M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48zM12 18a3.75 3.75 0 00.495-7.467 5.99 5.99 0 00-1.925 3.546 5.974 5.974 0 01-2.133-1A3.75 3.75 0 0012 18z" className="text-[#8F8F8F]" />,
  new: <LineIcon d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 00-2.456 2.456z" className="text-[#8F8F8F]" />,
  voted: <LineIcon d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18" className="text-[#8F8F8F]" />,
  unclaimed: <LineIcon d={ICON.flag} className="text-[#8F8F8F]" />,
  dept: (
    <LineIcon className="text-[#8F8F8F]">
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1" />
    </LineIcon>
  ),
};

export default function Highlights({ entries, recentEntries, deptPicks, userDept }: {
  entries: LibraryEntry[];
  recentEntries: RecentEntry[];
  deptPicks: DeptPick[];
  userDept: string | null;
}) {
  const [slideKey, setSlideKey] = useState<SlideKey | null>(null);
  const [paused, setPaused] = useState(false);

  // Hot this week is rising use only: a falling entry is not "hot", and its
  // badge would have read "+-26%".
  const hot: StripCard[] = entries
    .filter(e => e.week_count >= 3 && e.source === 'org' && e.is_published === 1 && e.trend_pct > 0)
    .sort((a, b) => b.trend_pct - a.trend_pct)
    .slice(0, 3)
    .map(e => ({
      id: e.id, name: e.name, type: e.type, description: e.description, install_guide: e.install_guide,
      badge: `+${e.trend_pct}%`, badgeTone: 'measured',
      meta: `${num(e.week_count)} uses this week · ${num(e.week_user_count ?? 0)} ${e.week_user_count === 1 ? 'user' : 'users'}`,
    }));

  const newCards: StripCard[] = recentEntries.slice(0, 3).map(e => ({
    id: e.id, name: e.name, type: e.type, description: e.description, install_guide: e.install_guide,
    badge: 'New', badgeTone: 'measured',
    meta: e.author_name ? `Claimed by ${e.author_name}` : 'Recently added',
  }));

  const topVoted: StripCard[] = entries
    .filter(e => e.vote_count > 0 && e.is_published === 1)
    .sort((a, b) => b.vote_count - a.vote_count)
    .slice(0, 3)
    .map(e => ({
      id: e.id, name: e.name, type: e.type, description: e.description, install_guide: e.install_guide,
      badge: `${num(e.vote_count)} ${e.vote_count === 1 ? 'vote' : 'votes'}`, badgeTone: 'measured',
      meta: `${num(e.invocation_count)} total uses · ${num(e.user_count)} ${e.user_count === 1 ? 'user' : 'users'}`,
    }));

  const unclaimed: StripCard[] = entries
    .filter(e => e.is_published === 0 && e.source === 'org')
    .sort((a, b) => b.invocation_count - a.invocation_count)
    .slice(0, 3)
    .map(e => ({
      id: e.id, name: e.name, type: e.type, description: e.description, install_guide: null,
      badge: 'No owner', badgeTone: 'neutral',
      meta: `${num(e.invocation_count)} uses · nobody has claimed this yet`,
    }));

  const deptCards: StripCard[] = deptPicks.slice(0, 3).map(e => ({
    id: e.id, name: e.name, type: e.type, description: e.description, install_guide: e.install_guide,
    badge: `${num(e.invocation_count)}×`, badgeTone: 'measured',
    meta: `${num(e.user_count)} ${e.user_count === 1 ? 'teammate' : 'teammates'} in ${userDept ?? 'your department'}`,
  }));

  const slides: Array<{ key: SlideKey; label: string; cards: StripCard[] }> = [
    { key: 'hot' as const,       label: 'Hot this week',    cards: hot },
    { key: 'new' as const,       label: 'New to the board', cards: newCards },
    { key: 'voted' as const,     label: 'Top voted',        cards: topVoted },
    { key: 'unclaimed' as const, label: 'Unclaimed',        cards: unclaimed },
    { key: 'dept' as const,      label: `${userDept ?? 'Your department'} picks`, cards: deptCards },
  ].filter(s => s.cards.length > 0);

  const keys = slides.map(s => s.key).join(',');

  // Auto-advance every 5 seconds; hovering the panel pauses it.
  useEffect(() => {
    if (paused || slides.length < 2) return;
    const order = keys.split(',') as SlideKey[];
    const t = setInterval(() => {
      setSlideKey(k => {
        const i = k ? order.indexOf(k) : 0;
        return order[(Math.max(i, 0) + 1) % order.length];
      });
    }, 5000);
    return () => clearInterval(t);
  }, [paused, slides.length, keys]);

  if (!slides.length) return <Panel title="Highlights"><Muted>Nothing to highlight yet. New, popular and unclaimed skills and connectors show here.</Muted></Panel>;

  const cur = slides.find(s => s.key === slideKey) ?? slides[0];

  return (
    <section
      className="bg-white border border-[#EAEAEA] rounded-[14px] min-w-0"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <PanelTabs
        label="Highlights"
        tabs={slides.map(s => ({
          value: s.key,
          label: <span className="inline-flex items-center gap-1.5">{SLIDE_ICON[s.key]}{s.label}</span>,
        }))}
        value={cur.key}
        onChange={setSlideKey}
      />
      <div role="tabpanel" className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4">
        {cur.cards.map(card => <HighlightCard key={card.id} card={card} />)}
      </div>
    </section>
  );
}
