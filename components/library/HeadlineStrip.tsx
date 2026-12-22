// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Board's headline figures, with the viewer's own standing.
import { Strip, Figure, Bar } from '@/components/precision/ui';
import { useConnectedProducts } from '@/components/shared/VendorSwitch';
import { num } from './board-helpers';
import type { LibraryData } from './board-types';

export default function HeadlineStrip({ data }: { data: LibraryData }) {
  const connected = useConnectedProducts();
  const ur = data.user_rank;
  const nextRankEntry = ur && ur.rank > 1
    ? data.leaderboard[ur.rank - 2]
    : null;
  const gapToNext = nextRankEntry ? nextRankEntry.total_count - ur!.total_count : 0;
  const { claimed, total } = data.capability;
  const pct = total > 0 ? Math.round((claimed / total) * 100) : 0;

  return (
    <Strip cols={5}>
      <div className="p-4 flex flex-col gap-1.5 min-w-0">
        <span className="text-[13px] text-[#666666]">Claimed</span>
        <span className="text-[24px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[#0A0A0A]">{num(claimed)} of {num(total)}</span>
        <Bar pct={pct} tone="measured" height={4} />
        <span className="text-[13px] text-[#8F8F8F]">have an owner</span>
      </div>
      <Figure
        label="Skill uses this week"
        value={data.stats.invocations_this_week.toLocaleString()}
        sub={`${data.stats.new_this_week} new to the board this week`}
      />
      <Figure label="Organisation skills" value={data.stats.skill_count.toLocaleString()} />
      {/* Organisation entries only, like the skills tile; the Connectors tab also lists Anthropic's. */}
      <Figure label="Organisation connectors" value={data.stats.connector_count.toLocaleString()} />
      {ur ? (
        <Figure
          label="Your standing"
          value={`#${ur.rank}`}
          sub={
            <>
              <span className="tabular-nums">{ur.total_count.toLocaleString()} uses</span>
              {gapToNext > 0 && <span className="tabular-nums"> · {num(gapToNext)} behind #{ur.rank - 1}</span>}
              <span className="block tabular-nums">{num(ur.skill_count)} skill · {num(ur.connector_count)} connector</span>
            </>
          }
        />
      ) : (
        <Figure label="Your standing" value={<span className="text-[14px] font-normal tracking-normal text-[#8F8F8F]">Not ranked yet</span>} sub={`Start using skills in ${connected?.openai ? (connected.claude ? 'Claude or ChatGPT' : 'ChatGPT') : 'Claude'} to earn your rank.`} />
      )}
    </Strip>
  );
}
