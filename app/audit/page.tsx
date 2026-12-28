// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Audit Log. Owns the filters and loading; the filters, table and detail pane are in
// components/audit.
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useCorePlatformGuard } from '@/components/shared/useCorePlatformGuard';
import { useConnectedProducts } from '@/components/shared/VendorSwitch';
import { useFigures } from '@/components/shared/useFigures';
import { setDayRange } from '@/lib/ui/day-range';
import { sharedGet } from '@/components/shared/shared-get';
import { PageBody, Notice, Empty, B, Tabs } from '@/components/precision/ui';
import AgentActions from '@/components/audit/AgentActions';
import AuditFilters from '@/components/audit/AuditFilters';
import EventDetail from '@/components/audit/EventDetail';
import EventsTable from '@/components/audit/EventsTable';
import type { AuditEvent, ChatThreadMessage, CoworkMessage, SessionSpend } from '@/components/audit/events';
import { isOpenAiSource } from '@/lib/openai/sources';
import { PRODUCT_ORDER } from '@/lib/pulse/cowork/products';
import { isOpenAiOnly, openAiConnected } from '@/lib/sources/connected-shared';
import { compareLabels, sortLabels } from '@/lib/ui/alphabetical';

/** Product-list values that are Work Pulse apps (sent as ?app=): Cowork alone, a group, or one app. */
const AUDIT_APP_VALUES = new Set<string>(['office', 'google', ...PRODUCT_ORDER]);

export default function AuditPage() {
  useCorePlatformGuard({ auditLog: true });
  const searchParams = useSearchParams();
  // ?tab=actions opens the Agent actions tab directly.
  const [tab, setTab] = useState<'log' | 'actions'>(() => (searchParams.get('tab') === 'actions' ? 'actions' : 'log'));
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/admin/session').then(r => r.json()).then(d => setRole(d?.user?.role ?? d?.role ?? null)).catch(() => {});
  }, []);
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // Set when /api/events refuses the caller (anyone but admin or manager).
  // The guard above also sends them elsewhere; this keeps the page from
  // ever showing a crash while that happens.
  const [noAccess, setNoAccess] = useState(false);
  const [noDepartment, setNoDepartment] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<AuditEvent | null>(null);

  // Cowork slide-over state
  const [coworkMessages, setCoworkMessages] = useState<CoworkMessage[]>([]);
  const [coworkLoading, setCoworkLoading] = useState(false);
  // Where the money went for the open conversation and prompt (loaded on open).
  const [sessionSpend, setSessionSpend] = useState<SessionSpend | null>(null);

  // Chat conversation thread slide-over state
  const [chatThreadMessages, setChatThreadMessages] = useState<ChatThreadMessage[]>([]);
  const [chatThreadLoading, setChatThreadLoading] = useState(false);

  // Filters
  const [product, setProduct] = useState('');
  const connected = useConnectedProducts();
  const openaiOnly = isOpenAiOnly(connected && { claude: connected.claude, openai: openAiConnected(connected) });
  // The Audit Log is the compliance record: it lists ChatGPT and Codex even while hidden elsewhere.
  const openaiConnected = openAiConnected(connected);
  const [sourceFilter, setSourceFilter] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  // Seeds once from ?q= (e.g. a "View in Audit Log" link from a PII alert) — the
  // URL isn't kept in sync afterwards, this is a one-time initial value only.
  const [searchQuery, setSearchQuery] = useState(() => searchParams.get('q') ?? '');
  const [searchDebounced, setSearchDebounced] = useState(searchQuery);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const PAGE_SIZE = 100;

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => setSearchDebounced(searchQuery), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Filters — department
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [sessionDepartment, setSessionDepartment] = useState<string | null>(null);
  // A manager only ever sees their own department, whatever is picked, so only it and its people are offered.
  const ownDepartment = role !== null && role !== 'admin' ? sessionDepartment : null;
  // A role with prompt text switched off searches by message ID only (the API ignores other text).
  const [promptsHidden, setPromptsHidden] = useState(false);

  // Load user list for the filter dropdown
  const [users, setUsers] = useState<Array<{ id: string; display_name: string | null; email: string; department?: string | null }>>([]);
  useEffect(() => {
    // Roles outside the directory get department names only (no id, name or
    // email); keep just the people the picker can show.
    fetch('/api/users?all=true').then(r => r.json())
      .then(d => setUsers(Array.isArray(d) ? d.filter(u => u && u.id && u.email) : []))
      .catch(() => {});
    sharedGet('/api/admin/session').then(r => r.json()).then(data => {
      setSessionDepartment(data?.user?.department ?? null);
      // Prompt text needs its own tick (Admin → Roles); without it the search matches message IDs only.
      const pages: string[] | null = Array.isArray(data?.user?.navPages) ? data.user.navPages : null;
      setPromptsHidden(data?.user?.role !== 'admin' && (pages ? !pages.includes('prompts') : Array.isArray(data?.user?.navOff) && data.user.navOff.includes('prompts')));
    }).catch(() => {});
  }, []);

  // Derive sorted unique department list from loaded users
  const departments = useMemo(() => {
    const depts = users.map(u => u.department).filter((d): d is string => Boolean(d));
    return sortLabels(Array.from(new Set(depts)));
  }, [users]);

  // The picker lists well over a hundred people, so it is sorted by the label
  // actually shown — display name where there is one, email otherwise — rather
  // than by whatever order the API returned. localeCompare so accented names
  // sort where a reader expects, and case never splits the list in two.
  const sortedUsers = useMemo(
    () => users.filter(u => !ownDepartment || u.department === ownDepartment).sort((a, b) =>
      compareLabels(a.display_name || a.email, b.display_name || b.email)),
    [users, ownDepartment],
  );

  // Only the newest request may answer: a filter changed quickly must not show the last one's events.
  const [, begin] = useFigures('events');
  // From the first event (0), or from the one after those listed (Load more).
  const fetchEvents = useCallback((from = 0) => {
    const request = begin('events');
    const params = new URLSearchParams();
    // One Product list: a Work Pulse app choice (Cowork alone, Claude in Office,
    // Claude in Google, or one app) goes as ?app=, every other product as ?product=.
    if (product) params.set(AUDIT_APP_VALUES.has(product) ? 'app' : 'product', product);
    if (sourceFilter) params.set('source', sourceFilter);
    if (userFilter) params.set('userId', userFilter);
    if (departmentFilter) params.set('department', departmentFilter);
    if (flaggedOnly) params.set('flagged', 'true');
    setDayRange(params, dateFrom, dateTo);
    if (searchDebounced) params.set('search', searchDebounced);
    params.set('limit', String(PAGE_SIZE + 1)); // fetch one extra to detect more
    params.set('offset', String(from));

    setLoading(true);
    fetch(`/api/events?${params}`)
      .then(async r => {
        if (r.status === 401 || r.status === 403) {
          const body = await r.json().catch(() => null);
          if (!request.current()) return [];
          if (body?.error === 'no_department') setNoDepartment(true);
          setNoAccess(true);
          return [];
        }
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then((data: unknown) => {
        if (!request.current()) return;
        setFailed(false);
        const rows: AuditEvent[] = Array.isArray(data) ? data : [];
        const hasMoreRows = rows.length > PAGE_SIZE;
        const page = rows.slice(0, PAGE_SIZE);
        setEvents(prev => (from === 0 ? page : [...prev, ...page]));
        setOffset(from);
        setHasMore(hasMoreRows);
      })
      .catch(e => { if (request.current()) { console.error(e); setFailed(true); } })
      .finally(() => { if (request.current()) setLoading(false); });
  }, [begin, product, sourceFilter, userFilter, departmentFilter, flaggedOnly, dateFrom, dateTo, searchDebounced]);

  // The list under the filters as they are now, for an open event whose conversation loads later.
  const refreshList = useRef(fetchEvents);
  useEffect(() => { refreshList.current = fetchEvents; fetchEvents(); }, [fetchEvents]);

  // When a cowork/code/chat event is selected, fetch the full conversation thread. Only the event
  // opened last may answer, so one person's conversation never shows in another event's pane.
  const [, beginEvent] = useFigures('event');
  const handleEventClick = useCallback((event: AuditEvent) => {
    const request = beginEvent('event');
    setSelectedEvent(event);
    setCoworkMessages([]);
    setChatThreadMessages([]);
    setSessionSpend(null);
    setCoworkLoading(false);
    setChatThreadLoading(false);

    const sessionId = event.session_id || (event.metadata ? JSON.parse(event.metadata)?.session_id : null);

    if ((event.surface === 'cowork' || event.surface === 'code') && sessionId) {
      const spendQs = new URLSearchParams({ sessionId });
      // ChatGPT and Codex rows are the prompt themselves; Claude's carry the prompt's id.
      const promptId = isOpenAiSource(event._source) ? event.id : event.prompt_id;
      if (promptId) spendQs.set('promptId', promptId);
      fetch(`/api/audit/session-spend?${spendQs}`)
        .then(r => (r.ok ? r.json() : null))
        .then(d => { if (request.current() && d?.conversation) setSessionSpend({ conversation: d.conversation, prompt: d.prompt ?? null }); })
        .catch(() => {});
      setCoworkLoading(true);
      fetch(`/api/cowork/messages?sessionId=${sessionId}`)
        .then(r => r.json())
        .then(data => {
          if (!request.current()) return;
          const msgs = data.messages || [];
          setCoworkMessages(msgs);
          // Sync selected event's flagged status with fresh DB data
          // (async AI triage may have updated it after the list was fetched)
          const thisMsg = msgs.find((m: CoworkMessage) => m.id === event.id);
          if (thisMsg && thisMsg.flagged !== event.flagged) {
            setSelectedEvent(prev => prev ? { ...prev, flagged: thisMsg.flagged, flag_reason: thisMsg.flag_reason } : prev);
            // Refresh the list so the table row status matches
            refreshList.current();
          }
        })
        .catch(console.error)
        .finally(() => { if (request.current()) setCoworkLoading(false); });
    } else if (event.surface === 'chat') {
      // Chat's session_id IS the conversation_id (see app/api/events/route.ts's
      // getChatEventsForAudit: session_id = r.conversation_id); metadata carries
      // the same value under conversation_id as a fallback for older rows.
      const conversationId = sessionId || (event.metadata ? (() => {
        try { return JSON.parse(event.metadata!)?.conversation_id || null; } catch { return null; }
      })() : null);

      if (conversationId) {
        setChatThreadLoading(true);
        fetch(`/api/chat/thread?conversationId=${conversationId}`)
          .then(r => r.json())
          .then(data => { if (request.current()) setChatThreadMessages(data.messages || []); })
          .catch(console.error)
          .finally(() => { if (request.current()) setChatThreadLoading(false); });
      }
    }
  }, [beginEvent]);

  const filtersActive = Boolean(searchDebounced || product || sourceFilter || userFilter || departmentFilter || flaggedOnly || dateFrom || dateTo);

  if (noAccess) return (
    <>
      <TopBar title="Audit Log" subtitle="Compliance event trail across Chat, Work and Code" />
      <PageBody>
        {noDepartment ? (
          <Notice tone="info" title="Your account has no department yet.">
            Managers see the Audit Log for their own department. Ask an admin to set your department.
          </Notice>
        ) : (
          <Notice tone="info" title="You don't have access to the Audit Log.">
            It shows what people typed, so only admins and managers can open it.{' '}
            <Link href="/pulse/me" className={B.link}>Go to My Pulse</Link>
          </Notice>
        )}
      </PageBody>
    </>
  );

  const tabs = (
    <Tabs<'log' | 'actions'>
      tabs={[{ value: 'log', label: 'Prompts and events' }, { value: 'actions', label: 'Agent actions' }]}
      value={tab}
      onChange={setTab}
      label="Audit Log views"
    />
  );

  if (tab === 'actions') return (
    <>
      <TopBar title="Audit Log" subtitle="Compliance event trail across Chat, Work and Code" />
      <PageBody>
        {tabs}
        <AgentActions isAdmin={role === 'admin'} />
      </PageBody>
    </>
  );

  return (
    <>
      <TopBar title="Audit Log" subtitle="Compliance event trail across Chat, Work and Code" />
      <PageBody>
        {tabs}
        {/* What each surface captures */}
        <Notice tone="info">
          <div className="flex flex-col gap-0.5 text-[13px]">
            <span><span className="font-semibold">Claude Code:</span> Prompts, models, cost and tool use.</span>
            <span><span className="font-semibold">Claude Cowork:</span> Prompts, models, cost and tool use.</span>
            <span><span className="font-semibold">Claude in Office and Claude in Google:</span> Prompts, models and tool use. No cost, and never the document&apos;s content.</span>
            <span><span className="font-semibold">Claude Chat:</span> Prompts, through Anthropic&apos;s Compliance API (Claude for Enterprise).</span>
            <span><span className="font-semibold">ChatGPT and Codex:</span> Prompts, through OpenAI&apos;s Compliance API (ChatGPT Enterprise or Edu).</span>
            <span>At most the first 50 words of a reply are kept, for Claude Code, Claude Cowork, ChatGPT and Codex.</span>
          </div>
        </Notice>

        {/* Search and filters */}
        <AuditFilters
          searchQuery={searchQuery} setSearchQuery={setSearchQuery} promptsHidden={promptsHidden}
          product={product} setProduct={setProduct}
          sourceFilter={sourceFilter} setSourceFilter={setSourceFilter}
          userFilter={userFilter} setUserFilter={setUserFilter}
          departmentFilter={departmentFilter} setDepartmentFilter={setDepartmentFilter}
          flaggedOnly={flaggedOnly} setFlaggedOnly={setFlaggedOnly}
          dateFrom={dateFrom} setDateFrom={setDateFrom}
          dateTo={dateTo} setDateTo={setDateTo}
          openaiOnly={openaiOnly}
          openaiConnected={openaiConnected}
          sortedUsers={sortedUsers}
          departments={departments}
          ownDepartment={ownDepartment}
          onRefresh={() => fetchEvents()}
        />

        {loading ? (
          <LoadingSpinner />
        ) : failed ? (
          <Notice tone="error" title="Couldn’t load this.">Try refreshing the page.</Notice>
        ) : events.length === 0 ? (
          // A search or filter that matches nothing is not an empty log.
          filtersActive ? (
            <Empty title="No events match your filters">
              Try a different search, or clear the filters.
            </Empty>
          ) : (
            <Empty
              title="No events yet"
              action={role === 'admin' ? <Link href="/admin/ingestion" className="text-[13px] font-medium text-[#1F6F8B] hover:underline">Open Admin → Ingestion</Link> : undefined}
            >
              Events appear here once people&apos;s activity starts to arrive.{role === 'admin' ? ' Admin → Ingestion shows what is connected.' : ''}
            </Empty>
          )
        ) : (
          <EventsTable
            events={events}
            selectedEvent={selectedEvent}
            handleEventClick={handleEventClick}
            hasMore={hasMore}
            loading={loading}
            onLoadMore={() => fetchEvents(offset + PAGE_SIZE)}
          />
        )}
      </PageBody>

      {/* Slide-over detail pane */}
      {selectedEvent && (
        <EventDetail
          selectedEvent={selectedEvent}
          onClose={() => setSelectedEvent(null)}
          sessionSpend={sessionSpend}
          coworkMessages={coworkMessages}
          coworkLoading={coworkLoading}
          chatThreadMessages={chatThreadMessages}
          chatThreadLoading={chatThreadLoading}
        />
      )}
    </>
  );
}
