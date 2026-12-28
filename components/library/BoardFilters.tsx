// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Lucide (ISC); see THIRD-PARTY-NOTICES.md.

'use client';

// The Board's search box and filters. The page owns their values, because it loads by them.
import { B, Chip } from '@/components/precision/ui';
import { num } from './board-helpers';
import type { LibraryData } from './board-types';

const FILTERS = [
  { label: 'All',        type: '',          claimed: '',      source: '' },
  { label: 'Skills',     type: 'skill',     claimed: '',      source: '' },
  { label: 'Connectors', type: 'connector', claimed: '',      source: '' },
  { label: 'Anthropic',  type: '',          claimed: '',      source: 'anthropic' },
  { label: 'Unclaimed',  type: '',          claimed: 'false', source: '' },
];

export default function BoardFilters({
  data, searchInput, setSearchInput, typeFilter, setTypeFilter, claimedFilter, setClaimedFilter,
  sourceFilter, setSourceFilter, deptFilter, setDeptFilter, sort, setSort,
}: {
  data: LibraryData | null;
  searchInput: string;
  setSearchInput: (v: string) => void;
  typeFilter: string;
  setTypeFilter: (v: string) => void;
  claimedFilter: string;
  setClaimedFilter: (v: string) => void;
  sourceFilter: string;
  setSourceFilter: (v: string) => void;
  deptFilter: string;
  setDeptFilter: (v: string) => void;
  sort: string;
  setSort: (v: string) => void;
}) {
  return (
    <div className="flex gap-2 items-center flex-wrap">
      <label className="flex-1 min-w-[220px] flex items-center gap-2 px-2.5 py-1.5 border border-[#DADADA] rounded-[10px] bg-white text-[#8F8F8F] focus-within:ring-2 focus-within:ring-[#1F6F8B]/30 focus-within:border-[#1F6F8B]">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
          <circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" />
        </svg>
        <input
          type="search"
          placeholder="Search skills and connectors"
          aria-label="Search skills and connectors"
          value={searchInput}
          onChange={e => setSearchInput(e.target.value)}
          className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[14px] text-[#0A0A0A] placeholder:text-[#8F8F8F]"
        />
      </label>
      {FILTERS.map(f => (
        <Chip
          key={f.label}
          on={typeFilter === f.type && claimedFilter === f.claimed && sourceFilter === f.source}
          onClick={() => { setTypeFilter(f.type); setClaimedFilter(f.claimed); setSourceFilter(f.source); }}
        >
          {f.label}
          {f.claimed === 'false' && data?.unclaimed_count ? (
            <span className="ml-1.5 tabular-nums">{num(data.unclaimed_count)}</span>
          ) : null}
        </Chip>
      ))}
      <select
        aria-label="Department"
        value={deptFilter}
        onChange={e => setDeptFilter(e.target.value)}
        className={B.select}
      >
        <option value="">All departments</option>
        {(data?.has_department || deptFilter) && <option value="mine">Available to my department</option>}
      </select>
      <select
        aria-label="Sort"
        value={sort}
        onChange={e => setSort(e.target.value)}
        className={B.select}
      >
        <option value="most_used">Most used</option>
        <option value="trending">Trending</option>
        <option value="most_voted">Most voted</option>
        <option value="newest">Newest</option>
      </select>
    </div>
  );
}
