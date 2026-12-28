// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Board's leaderboard of people by skill and connector uses.
import { useState } from 'react';
import { Panel, Tag, Muted, cx } from '@/components/precision/ui';
import { initials, num, sinceLabel } from './board-helpers';
import type { LeaderboardUser, UserRank } from './board-types';

export default function LeaderboardSidebar({
  users,
  userRank,
  since,
}: {
  users: LeaderboardUser[];
  userRank: UserRank | null;
  since: number | null;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const subtitle = since ? `Skill and connector uses ${sinceLabel(since).replace('Since', 'since')}` : 'Skill and connector uses';
  if (!users.length) return <Panel title="Leaderboard" subtitle="Skill and connector uses"><Muted>No skill or connector uses yet.</Muted></Panel>;
  return (
    <Panel title="Leaderboard" subtitle={subtitle} flush>
      {users.map((u, i) => {
        const isYou = userRank?.user_id === u.user_id;
        const isHovered = hoveredId === u.user_id;
        const hasDetails = u.top_skills.length > 0 || u.top_connectors.length > 0;
        return (
          <div
            key={u.user_id}
            className={cx('flex items-center gap-2.5 px-4 py-2 border-t border-[#F2F2F2] first:border-t-0', isYou && 'bg-[#F5F8FF]')}
          >
            <span className="w-6 shrink-0 text-[#8F8F8F] tabular-nums">#{i + 1}</span>
            <span className="w-6 h-6 rounded-full bg-[#F2F2F2] text-[11px] font-semibold text-[#4D4D4D] inline-flex items-center justify-center shrink-0">
              {initials(u.display_name)}
            </span>
            <span className="flex flex-col min-w-0 flex-1 relative">
              <span
                className={cx('truncate cursor-default font-medium', isYou ? 'text-[#1F6F8B]' : 'text-[#0A0A0A]',
                  hasDetails && 'underline decoration-dotted underline-offset-2 decoration-[#B3B3B3]')}
                onMouseEnter={() => hasDetails && setHoveredId(u.user_id)}
                onMouseLeave={() => setHoveredId(null)}
              >
                {u.display_name ?? 'Unknown'}{isYou ? ' (you)' : ''}
              </span>
              {isHovered && hasDetails && (
                <div
                  className="absolute bottom-full left-0 mb-2 z-50 w-56 bg-white rounded-[14px] border border-[#EAEAEA] shadow-[0_4px_16px_rgba(0,0,0,0.08)] p-3 pointer-events-none flex flex-col gap-2"
                  onMouseEnter={() => setHoveredId(u.user_id)}
                  onMouseLeave={() => setHoveredId(null)}
                >
                  <span className="text-[13px] font-semibold text-[#0A0A0A]">{u.display_name ?? 'Unknown'}</span>
                  {u.top_skills.length > 0 && (
                    <div>
                      <p className="m-0 mb-1 text-[12px] text-[#666666]">Skills</p>
                      <div className="flex flex-wrap gap-1">
                        {u.top_skills.map(s => <Tag key={s}>{s}</Tag>)}
                      </div>
                    </div>
                  )}
                  {u.top_connectors.length > 0 && (
                    <div>
                      <p className="m-0 mb-1 text-[12px] text-[#666666]">Connectors</p>
                      <div className="flex flex-wrap gap-1">
                        {u.top_connectors.map(c => <Tag key={c}>{c}</Tag>)}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <span className="text-[12px] text-[#8F8F8F] tabular-nums">
                {num(u.skill_count)} skill · {num(u.connector_count)} connector
              </span>
            </span>
            <span className="font-medium tabular-nums shrink-0">{u.total_count.toLocaleString()}</span>
          </div>
        );
      })}

      {/* The current user's position when outside the top five */}
      {userRank && userRank.rank > 5 && (
        <div className="flex items-center gap-2.5 px-4 py-2 border-t border-dashed border-[#DADADA] bg-[#F5F8FF]">
          <span className="w-6 shrink-0 font-medium text-[#1F6F8B] tabular-nums">#{userRank.rank}</span>
          <span className="w-6 h-6 rounded-full bg-white border border-[#1F6F8B] text-[11px] font-semibold text-[#1F6F8B] inline-flex items-center justify-center shrink-0">
            me
          </span>
          <span className="flex-1 font-medium text-[#1F6F8B]">You</span>
          <span className="font-medium tabular-nums text-[#1F6F8B] shrink-0">{userRank.total_count.toLocaleString()}</span>
        </div>
      )}
    </Panel>
  );
}
