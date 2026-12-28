// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import DeletePersonDialog from '@/components/admin/DeletePersonDialog';
import Link from 'next/link';
import { PageBody, Panel, Tabs, Tag, Pill, Empty, Notice, T, B, cx, LOAD_FAILED } from '@/components/precision/ui';

interface UserRow {
  id: string;
  email: string;
  display_name: string | null;
  last_seen_at: number | null;
  adoption_health: string;
  primary_surface: string;
  messages_7d: number;
  open_alerts: number;
  source: string | null;
}

interface DeactivatedUser {
  id: string;
  email: string;
  display_name: string | null;
  last_seen_at: number | null;
  deactivated_at: number | null;
  deactivation_reason: string | null;
  source: string | null;
}

type Tab = 'active' | 'deactivated';

interface Page<R> { users: R[]; total: number; page: number; pageSize: number }

/** Quiet row action (Deactivate). */
const ROW_ACTION =
  'inline-flex items-center justify-center text-[13px] font-medium px-2.5 py-1 rounded-[10px] text-[#666666] hover:text-[#0A0A0A] hover:bg-[#F2F2F2] disabled:opacity-50 disabled:cursor-not-allowed';

/** Delete: quiet, because its question comes next (DeletePersonDialog). */
const ROW_DELETE =
  'inline-flex items-center justify-center text-[13px] font-medium px-2.5 py-1 rounded-[10px] text-[#8F8F8F] hover:text-[#B42318] hover:bg-[#FFF5F4] disabled:opacity-50 disabled:cursor-not-allowed';

/** Activity status as a pill (active / shallow / inactive). */
function healthTone(value: string): 'good' | 'warn' | 'neutral' {
  if (value === 'active') return 'good';
  if (value === 'shallow') return 'warn';
  return 'neutral';
}

function formatDate(epochS: number | null): string {
  return epochS ? new Date(epochS * 1000).toLocaleDateString('en-GB') : 'never';
}

/** "51 to 100 of 1,584", with Previous and Next when there is more than one page. */
function PageControls({ data, onPage }: { data: Page<unknown>; onPage: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  if (pages <= 1) return null;
  const first = (data.page - 1) * data.pageSize + 1;
  const n = (v: number) => v.toLocaleString('en-GB');
  return (
    <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-t border-[#F2F2F2]">
      <span role="status" className="text-[13px] text-[#666666] tabular-nums">{n(first)} to {n(first + data.users.length - 1)} of {n(data.total)}</span>
      <span className="flex gap-2">
        <button type="button" className={B.secondary} disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</button>
        <button type="button" className={B.secondary} disabled={data.page >= pages} onClick={() => onPage(data.page + 1)}>Next</button>
      </span>
    </div>
  );
}

const people = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'person' : 'people'}`;

export default function UsersPage() {
  const [tab, setTab] = useState<Tab>('active');
  const [active, setActive] = useState<Page<UserRow> | null>(null);
  const [gone, setGone] = useState<Page<DeactivatedUser> | null>(null);
  /** For the tab's label: everyone deactivated, whatever the search. */
  const [deactivatedTotal, setDeactivatedTotal] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [failed, setFailed] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  /** Whose deletion is being asked about. */
  const [confirmDelete, setConfirmDelete] = useState<{ id: string; name: string; email: string } | null>(null);
  const [working, setWorking] = useState<string | null>(null);

  // Search once typing pauses, from the first page.
  useEffect(() => {
    if (typed.trim() === search) return;
    const t = setTimeout(() => { setSearch(typed.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [typed, search]);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    const query = `page=${page}&q=${encodeURIComponent(search)}${tab === 'deactivated' ? '&deactivated=true' : ''}`;
    fetch(`/api/users?${query}`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => { if (!cancelled) { if (tab === 'active') setActive(d); else { setGone(d); if (!search) setDeactivatedTotal(d.total); } } })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [tab, search, page, reload]);

  // On opening and after each change; the Deactivated tab's own reads keep it current too.
  useEffect(() => {
    fetch('/api/users?deactivated=true&page=1')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setDeactivatedTotal(d.total); })
      .catch(() => {});
  }, [reload]);

  // What went wrong with one row is about the rows on show.
  useEffect(() => setActionError(null), [tab, search, page]);

  const top = useRef<HTMLDivElement>(null);
  /** The next page is read from its first row, not from where the button was. */
  const turnPage = (p: number) => { setPage(p); top.current?.scrollIntoView({ block: 'start' }); };

  const changeTab = useCallback((t: Tab) => { setTab(t); setPage(1); }, []);

  /** Runs one change, then reads the page on show again. */
  function change(userId: string, request: () => Promise<Response>, failure: string) {
    setWorking(userId);
    setActionError(null);
    request()
      .then(r => { if (!r.ok) throw new Error(String(r.status)); })
      .catch(() => setActionError(failure))
      // Read the list again either way: after a dropped connection the change may have gone through.
      .finally(() => { setConfirmDelete(null); setWorking(null); setReload(n => n + 1); });
  }

  function handleDelete(userId: string) {
    change(userId, () => fetch(`/api/users?userId=${encodeURIComponent(userId)}`, { method: 'DELETE' }), "Couldn't confirm this person was deleted. The list has been read again.");
  }

  const patch = (userId: string, action: 'deactivate' | 'reactivate') => () => fetch('/api/users', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: userId, action }),
  });
  const handleDeactivate = (userId: string) => change(userId, patch(userId, 'deactivate'), "Couldn't deactivate this person.");
  const handleReactivate = (userId: string) => change(userId, patch(userId, 'reactivate'), "Couldn't reactivate this person.");

  const tabs: Array<{ value: Tab; label: ReactNode }> = [
    { value: 'active', label: 'Active' },
    {
      value: 'deactivated',
      label: (
        <span className="inline-flex items-center gap-1.5">
          Deactivated
          {(deactivatedTotal ?? 0) > 0 && (
            <span className="text-[12px] text-[#1F6F8B] tabular-nums">{deactivatedTotal!.toLocaleString('en-GB')}</span>
          )}
        </span>
      ),
    },
  ];

  return (
    <>
      <TopBar title="User Insights" subtitle="Who is using AI, and how much" />
      <PageBody>
        <Tabs tabs={tabs} value={tab} onChange={changeTab} label="User status" />
        <div ref={top} className="scroll-mt-20">
          <input
            type="search"
            value={typed}
            onChange={e => setTyped(e.target.value)}
            placeholder="Search by name or email"
            aria-label="Search by name or email"
            className={cx(B.input, 'w-full max-w-[360px]')}
          />
        </div>
        <p className="m-0 text-[13px] text-[#666666] leading-5">
          <strong className="font-medium text-[#0A0A0A]">Deactivate</strong> hides someone from lists of people. They can still sign in, and their activity is still collected and counted. To stop them signing in, delete their account on{' '}
          <Link href="/admin/security" className={B.link}>Access &amp; Keys</Link>.
        </p>
        {failed && <Notice tone="error" action={<button type="button" onClick={() => setReload(n => n + 1)} className={B.secondary}>Try again</button>}>{LOAD_FAILED}</Notice>}
        {actionError && <Notice tone="error">{actionError}</Notice>}

        {/* Active users tab */}
        {tab === 'active' && (
          !active ? (
            !failed && <LoadingSpinner />
          ) : active.users.length === 0 ? (
            search ? <Empty title={`No active users match “${search}”`} /> : (
              <Empty title="No users found">
                People appear here once their activity arrives, or when you load them on Admin → Ingestion.
              </Empty>
            )
          ) : (
            <Panel title="Active users" subtitle={people(active.total)} flush>
              <div className="relative overflow-x-auto">
                <table className={T.table}>
                  <thead>
                    <tr className={T.headRow}>
                      <th className={T.th}>Name / email</th>
                      <th className={T.th}>Last active</th>
                      <th className={T.th}>Main product</th>
                      <th className={T.thRight}>Messages (7d)</th>
                      <th className={T.th}>Status</th>
                      <th className={T.thRight}>Alerts</th>
                      <th className={T.th}><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {active.users.map(user => {
                      return (
                        <tr key={user.id} className={T.row}>
                          <td className={T.td}>
                            <div className="flex items-center gap-2">
                              <div className="min-w-0">
                                <Link href={`/admin/users/${user.id}`} className="text-[#0A0A0A] font-medium hover:text-[#1F6F8B] hover:underline">
                                  {user.display_name || user.email}
                                </Link>
                                {user.display_name && (
                                  <p className="m-0 text-[13px] text-[#8F8F8F]">{user.email}</p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className={cx(T.tdMute, 'whitespace-nowrap tabular-nums')}>{formatDate(user.last_seen_at)}</td>
                          <td className={T.td}>
                            <Tag>{user.primary_surface}</Tag>
                          </td>
                          <td className={cx(T.tdRight, 'font-medium')}>{Number(user.messages_7d).toLocaleString('en-GB')}</td>
                          <td className={T.td}>
                            <Pill tone={healthTone(user.adoption_health)}>{user.adoption_health}</Pill>
                          </td>
                          <td className={T.tdRight}>
                            {user.open_alerts > 0 ? (
                              <span className="text-[#B42318] font-medium">{user.open_alerts}</span>
                            ) : (
                              <span className="text-[#B3B3B3]">0</span>
                            )}
                          </td>
                          <td className={T.tdRight}>
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => handleDeactivate(user.id)}
                                disabled={working === user.id}
                                className={ROW_ACTION}
                              >
                                Deactivate
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDelete({ id: user.id, name: user.display_name || user.email, email: user.email })}
                                disabled={working === user.id}
                                className={ROW_DELETE}
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <PageControls data={active} onPage={turnPage} />
            </Panel>
          )
        )}

        {/* Deactivated users tab */}
        {tab === 'deactivated' && (
          !gone ? (
            !failed && <LoadingSpinner />
          ) : gone.users.length === 0 ? (
            search ? <Empty title={`No deactivated users match “${search}”`} /> : (
              <Empty title="No deactivated users">
                People you deactivate appear here, and so do people the daily clean-up finds inactive. Those come back by themselves once they are active again.
              </Empty>
            )
          ) : (
            <Panel title="Deactivated users" subtitle={people(gone.total)} flush>
              <div className="relative overflow-x-auto">
                <table className={T.table}>
                  <thead>
                    <tr className={T.headRow}>
                      <th className={T.th}>Name / email</th>
                      <th className={T.th}>Last active</th>
                      <th className={T.th}>Deactivated</th>
                      <th className={T.th}>Reason</th>
                      <th className={T.th}><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {gone.users.map(user => (
                      <tr key={user.id} className={T.row}>
                        <td className={T.td}>
                          <div className="flex items-center gap-2">
                            <div className="min-w-0">
                              <span className="text-[#4D4D4D] font-medium">{user.display_name || user.email}</span>
                              {user.display_name && (
                                <p className="m-0 text-[13px] text-[#8F8F8F]">{user.email}</p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className={cx(T.tdMute, 'whitespace-nowrap tabular-nums')}>{formatDate(user.last_seen_at)}</td>
                        <td className={cx(T.tdMute, 'whitespace-nowrap tabular-nums')}>{formatDate(user.deactivated_at)}</td>
                        <td className={cx(T.tdMute, 'text-[13px]')}>
                          {user.deactivation_reason === 'stale_otel_auto'
                            ? 'Auto (30d inactive)'
                            : user.deactivation_reason === 'manual_admin'
                            ? 'Manual'
                            : (user.deactivation_reason ?? 'Not recorded')}
                        </td>
                        <td className={T.tdRight}>
                          <div className="flex items-center justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => handleReactivate(user.id)}
                              disabled={working === user.id}
                              className={B.secondary}
                            >
                              Reactivate
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete({ id: user.id, name: user.display_name || user.email, email: user.email })}
                              disabled={working === user.id}
                              className={ROW_DELETE}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PageControls data={gone} onPage={turnPage} />
            </Panel>
          )
        )}
        {confirmDelete && (
          <DeletePersonDialog
            userId={confirmDelete.id}
            email={confirmDelete.email}
            name={confirmDelete.name}
            deleting={working === confirmDelete.id}
            onCancel={() => setConfirmDelete(null)}
            onConfirm={() => handleDelete(confirmDelete.id)}
          />
        )}
      </PageBody>
    </>
  );
}
