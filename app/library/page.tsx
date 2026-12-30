// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Skills and Connectors Board. Owns the filters, loading and voting; each panel is in
// components/library.
import { useEffect, useRef, useState, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { PageBody, Toolbar, B, Notice, Muted } from '@/components/precision/ui';
import { useFigures } from '@/components/shared/useFigures';
import AnthropicCatalog from '@/components/library/AnthropicCatalog';
import BoardFilters from '@/components/library/BoardFilters';
import DeptBreakdown from '@/components/library/DeptBreakdown';
import FilteredList from '@/components/library/FilteredList';
import HeadlineStrip from '@/components/library/HeadlineStrip';
import Highlights from '@/components/library/Highlights';
import LeaderboardSidebar from '@/components/library/LeaderboardSidebar';
import SkillsToTry from '@/components/library/SkillsToTry';
import TabbedTopList from '@/components/library/TabbedTopList';
import ToolRiskPanels from '@/components/library/ToolRiskPanels';
import UnclaimedBanner from '@/components/library/UnclaimedBanner';
import { ICON, LineIcon } from '@/components/library/board-parts';
import { boardLists } from '@/components/library/board-lists';
import type { LibraryData } from '@/components/library/board-types';

export default function LibraryPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [data, setData] = useState<LibraryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [typeFilter, setTypeFilter] = useState('');
  const [claimedFilter, setClaimedFilter] = useState(() => searchParams.get('claimed') ?? '');
  const [sourceFilter, setSourceFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [sort, setSort] = useState('most_used');
  const [q, setQ] = useState('');
  const [searchInput, setSearchInput] = useState('');

  // Only the newest request may answer: a filter changed quickly must not show the last one's entries.
  const [, begin] = useFigures('entries');
  const fetchData = useCallback(async () => {
    const request = begin('entries');
    setLoading(true);
    const p = new URLSearchParams({ per_page: '200' });
    if (typeFilter)    p.set('type', typeFilter);
    if (claimedFilter) p.set('claimed', claimedFilter);
    if (sourceFilter)  p.set('source', sourceFilter);
    if (deptFilter)    p.set('department', deptFilter);
    if (sort)          p.set('sort', sort);
    if (q)             p.set('q', q);
    try {
      const res = await fetch(`/api/library?${p}`);
      if (!res.ok) throw new Error(String(res.status));
      const first = await res.json() as LibraryData;
      // The API returns at most 200 entries a page. Read the rest too, so the
      // Skills and Connectors tabs list and count every entry, matching the
      // headline figures.
      const pages = Math.ceil((first.total ?? 0) / 200);
      const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => {
        const pp = new URLSearchParams(p);
        pp.set('page', String(i + 2));
        return fetch(`/api/library?${pp}`).then(r => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json() as Promise<LibraryData>;
        });
      }));
      if (!request.current()) return;
      setData({ ...first, entries: [...first.entries, ...rest.flatMap(d => d.entries)] });
      setFailed(false);
    } catch {
      if (!request.current()) return;
      // A failed load says so, and never leaves the last filter's entries on show.
      setData(null);
      setFailed(true);
    } finally {
      if (request.current()) setLoading(false);
    }
  }, [begin, typeFilter, claimedFilter, sourceFilter, deptFilter, sort, q]);

  // The Board under the filters as they are now, for a vote answered later.
  const reload = useRef(fetchData);
  useEffect(() => { reload.current = fetchData; fetchData(); }, [fetchData]);

  useEffect(() => {
    const t = setTimeout(() => setQ(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Handle ?claimed=false from banner link
  useEffect(() => {
    if (claimedFilter === 'false') setBannerDismissed(true);
  }, [claimedFilter]);

  const handleVote = async (id: number) => {
    const before = data?.entries.find(e => e.id === id);
    setData(prev => {
      if (!prev) return prev;
      const entry = prev.entries.find(e => e.id === id);
      if (!entry) return prev;
      const nowVoted = !entry.user_voted;
      return {
        ...prev,
        entries: prev.entries.map(e => e.id === id
          ? { ...e, user_voted: nowVoted ? 1 : 0, vote_count: e.vote_count + (nowVoted ? 1 : -1) }
          : e),
      };
    });
    const res = await fetch(`/api/library/${id}/vote`, { method: 'POST' }).catch(() => null);
    if (res?.ok) {
      const { voted, count } = await res.json() as { voted: boolean; count: number };
      setData(prev => prev ? {
        ...prev,
        entries: prev.entries.map(e => e.id === id ? { ...e, user_voted: voted ? 1 : 0, vote_count: count } : e),
      } : prev);
    } else {
      // Not saved: shown as it was, also when there is no connection to load the Board again.
      if (before) setData(prev => prev ? {
        ...prev,
        entries: prev.entries.map(e => e.id === id ? { ...e, user_voted: before.user_voted, vote_count: before.vote_count } : e),
      } : prev);
      if (res) reload.current();
    }
  };

  const isFiltered = !!(typeFilter || claimedFilter || sourceFilter || deptFilter || q);
  const lists = boardLists(data?.entries ?? []);

  if (loading && !data) return (
    <>
      <TopBar title="Skills and Connectors Board" subtitle="Discover, claim, and compete: your org's AI capability in one place" />
      <LoadingSpinner />
    </>
  );

  return (
    <>
      <TopBar title="Skills and Connectors Board" subtitle="Discover, claim, and compete: your org's AI capability in one place" />

      <PageBody>
        <Toolbar>
          <button type="button" className={B.primary} onClick={() => router.push('/library/submit')}>
            <LineIcon d={ICON.plus} />
            Submit a skill
          </button>
        </Toolbar>

        {!loading && failed && <Notice tone="error" title="Couldn’t load the board.">Try refreshing the page.</Notice>}

        {/* Headline figures */}
        {data && <HeadlineStrip data={data} />}

        {/* Unclaimed banner */}
        {!bannerDismissed && data && (data.unclaimed_count ?? 0) > 0 && (
          <UnclaimedBanner
            count={data.unclaimed_count ?? 0}
            inUse={data.unclaimed_in_use_count ?? 0}
            onDismiss={() => setBannerDismissed(true)}
            onClaim={() => { setTypeFilter(''); setClaimedFilter('false'); setSourceFilter(''); }}
          />
        )}

        {/* Search + filters */}
        <BoardFilters
          data={data}
          searchInput={searchInput} setSearchInput={setSearchInput}
          typeFilter={typeFilter} setTypeFilter={setTypeFilter}
          claimedFilter={claimedFilter} setClaimedFilter={setClaimedFilter}
          sourceFilter={sourceFilter} setSourceFilter={setSourceFilter}
          deptFilter={deptFilter} setDeptFilter={setDeptFilter}
          sort={sort} setSort={setSort}
        />

        {loading && <div className="py-6 text-center"><Muted>Loading…</Muted></div>}

        {/* Filtered view */}
        {!loading && isFiltered && data && (
          <FilteredList entries={data.entries} onVote={handleVote} />
        )}

        {/* Default view */}
        {!loading && !isFiltered && data && (
          <>
            <Highlights entries={data.entries} recentEntries={data.recent_entries} deptPicks={data.dept_picks} userDept={data.user_dept} />

            {/* Left: the list and departments. Right: leaderboard and skills to try. */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-2 flex flex-col gap-4 min-w-0">
                <TabbedTopList
                  skills={lists.skills}
                  connectors={lists.connectors}
                  skillTotal={lists.skills.length}
                  connectorTotal={lists.connectors.length}
                  connectorAnthropic={lists.anthropicConnectorCount}
                  since={data.uses_since}
                  onVote={handleVote}
                />
                <DeptBreakdown rows={data.dept_breakdown} />
              </div>
              <div className="flex flex-col gap-4 min-w-0">
                <LeaderboardSidebar users={data.leaderboard} userRank={data.user_rank} since={data.uses_since} />
                <SkillsToTry skills={data.skills_to_try} />
                {/* Skills and connectors only one person uses, and claimed ones nobody uses */}
                <ToolRiskPanels />
              </div>
            </div>

            {/* Anthropic catalogue: skills only; connectors appear in the list above */}
            <AnthropicCatalog entries={lists.anthropicSkills} onVote={handleVote} />
          </>
        )}
      </PageBody>
    </>
  );
}
