// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Lucide (ISC); see THIRD-PARTY-NOTICES.md.

'use client';

// The Audit Log's search box and filters. The page owns their values, because it loads by them.
import { B } from '@/components/precision/ui';
import { FAMILY_LABEL, FAMILY_ORDER, productFullName, productsIn } from '@/lib/pulse/cowork/products';

export default function AuditFilters({
  searchQuery, setSearchQuery, promptsHidden, product, setProduct, sourceFilter, setSourceFilter, userFilter, setUserFilter,
  departmentFilter, setDepartmentFilter, flaggedOnly, setFlaggedOnly, dateFrom, setDateFrom, dateTo, setDateTo,
  openaiOnly, openaiConnected, sortedUsers, departments, ownDepartment, onRefresh,
}: {
  /** Prompt text is switched off for the viewer's role: the search matches message IDs only. */
  promptsHidden: boolean;
  searchQuery: string;
  setSearchQuery: (v: string) => void;
  product: string;
  setProduct: (v: string) => void;
  sourceFilter: string;
  setSourceFilter: (v: string) => void;
  userFilter: string;
  setUserFilter: (v: string) => void;
  departmentFilter: string;
  setDepartmentFilter: (v: string) => void;
  flaggedOnly: boolean;
  setFlaggedOnly: (v: boolean) => void;
  dateFrom: string;
  setDateFrom: (v: string) => void;
  dateTo: string;
  setDateTo: (v: string) => void;
  openaiOnly: boolean;
  openaiConnected: boolean;
  sortedUsers: Array<{ id: string; display_name: string | null; email: string }>;
  departments: string[];
  /** Set for a manager: the one department they see, so there is nothing to choose. */
  ownDepartment: string | null;
  onRefresh: () => void;
}) {
  return (
    <div className="flex flex-wrap gap-2 items-center">
      <label className="flex-grow min-w-[240px] flex items-center gap-2 px-2.5 py-1.5 border border-[#DADADA] rounded-[10px] bg-white text-[#8F8F8F] focus-within:ring-2 focus-within:ring-[#1F6F8B]/30 focus-within:border-[#1F6F8B]">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>
        <input
          type="text"
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder={promptsHidden ? 'Search by message ID' : 'Search by message ID, name, email or content'}
          aria-label="Search events"
          className="flex-grow min-w-0 bg-transparent border-0 outline-none text-[14px] text-[#0A0A0A] placeholder:text-[#8F8F8F]"
        />
      </label>

      <select value={product} onChange={e => setProduct(e.target.value)} className={B.select} aria-label="Product">
        <option value="">All products</option>
        {!openaiOnly && (
          <optgroup label="Claude">
            <option value="claude_chat">Claude Chat</option>
            <option value="cowork">Claude Cowork</option>
            {FAMILY_ORDER.filter(f => f !== 'cowork').map(f => [
              <option key={f} value={f}>{FAMILY_LABEL[f]} (all apps)</option>,
              ...productsIn(f).map(p => <option key={p} value={p}>{'  '}{productFullName(p)}</option>),
            ])}
            <option value="claude_code">Claude Code</option>
          </optgroup>
        )}
        {openaiConnected && (
          <optgroup label="ChatGPT and Codex">
            <option value="chatgpt_chat">ChatGPT Chat</option>
            <option value="chatgpt_work">ChatGPT Work</option>
            <option value="codex">Codex</option>
          </optgroup>
        )}
      </select>

      <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)} className={B.select} aria-label="Source">
        <option value="">All sources</option>
        {!openaiOnly && <option value="otel">OpenTelemetry (Claude)</option>}
        {!openaiOnly && <option value="compliance">Anthropic Compliance API (Claude Chat)</option>}
        {openaiConnected && <option value="openai">OpenAI Compliance API (ChatGPT and Codex)</option>}
      </select>

      <select value={userFilter} onChange={e => setUserFilter(e.target.value)} className={`${B.select} max-w-[220px]`} aria-label="User">
        <option value="">All users</option>
        {sortedUsers.map(u => (
          <option key={u.id} value={u.id}>{u.display_name || u.email}</option>
        ))}
      </select>

      {ownDepartment ? (
        <span className="text-[13px] text-[#4D4D4D]">{ownDepartment} only</span>
      ) : (
        <select value={departmentFilter} onChange={e => setDepartmentFilter(e.target.value)} className={B.select} aria-label="Department">
          <option value="">All departments</option>
          {departments.map(d => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
      )}

      <label className="flex items-center gap-1.5 text-[13px] text-[#4D4D4D]">
        <input
          type="checkbox"
          checked={flaggedOnly}
          onChange={e => setFlaggedOnly(e.target.checked)}
          className="rounded-[6px] border-[#DADADA] accent-[#1F6F8B]"
        />
        Flagged only
      </label>

      <input
        type="date"
        value={dateFrom}
        onChange={e => setDateFrom(e.target.value)}
        className={`${B.input} !text-[13px] !py-1`}
        aria-label="From date"
      />
      <input
        type="date"
        value={dateTo}
        onChange={e => setDateTo(e.target.value)}
        className={`${B.input} !text-[13px] !py-1`}
        aria-label="To date"
      />
      <button type="button" onClick={onRefresh} className={B.primary}>
        Refresh
      </button>
    </div>
  );
}
