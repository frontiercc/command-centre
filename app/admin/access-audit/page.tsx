// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState, useCallback } from 'react';
import TopBar from '@/components/layout/TopBar';
import { useFigures } from '@/components/shared/useFigures';
import { setDayRange } from '@/lib/ui/day-range';
import { PageBody, Toolbar, Panel, PanelFoot, T, Tag, Pill, B, Empty, Muted, Notice, cx } from '@/components/precision/ui';

interface AuditRow {
  id: number;
  actor_id: string;
  actor_email: string;
  actor_ip: string | null;
  resource: string;
  action: string;
  outcome: string;
  detail: string | null;
  occurred_at: number;
}

export default function AccessAuditPage() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [emailInput, setEmailInput] = useState('');
  const [actorEmail, setActorEmail] = useState('');
  const [resource, setResource] = useState('');
  const [action, setAction] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // The email filter applies once the typing stops.
  useEffect(() => {
    const timer = setTimeout(() => setActorEmail(emailInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [emailInput]);

  // Only the newest request may answer: a filter changed quickly must not show the last one's entries.
  const [state, begin] = useFigures('entries');
  const fetchLogs = useCallback(() => {
    const request = begin('entries');
    const p = new URLSearchParams();
    if (actorEmail) p.set('actorEmail', actorEmail);
    if (resource)   p.set('resource', resource);
    if (action)     p.set('action', action);
    setDayRange(p, dateFrom, dateTo);
    setLoading(true);
    fetch(`/api/access-audit?${p}`)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => { if (request.current()) { setRows(d); request.ready(); } })
      .catch(e => { if (request.current()) { console.error(e); request.failed(); } })
      .finally(() => { if (request.current()) setLoading(false); });
  }, [begin, actorEmail, resource, action, dateFrom, dateTo]);

  useEffect(() => { fetchLogs(); }, [fetchLogs]);

  const exportCsv = () => {
    const p = new URLSearchParams();
    if (actorEmail) p.set('actorEmail', actorEmail);
    if (resource)   p.set('resource', resource);
    if (action)     p.set('action', action);
    setDayRange(p, dateFrom, dateTo);
    p.set('format', 'csv');
    window.location.href = `/api/access-audit?${p}`;
  };

  return (
    <>
      <TopBar title="Access Audit Log" subtitle="Immutable record of admin data access: who accessed what and when (SOC2)" />
      <PageBody>

        {/* Filters */}
        <Toolbar>
          <input
            type="text"
            value={emailInput}
            onChange={e => setEmailInput(e.target.value)}
            placeholder="Filter by email..."
            aria-label="Filter by email"
            className={cx(B.input, 'w-full sm:w-52')}
          />
          <select
            value={resource}
            onChange={e => setResource(e.target.value)}
            aria-label="Resource"
            className={B.select}
          >
            <option value="">All resources</option>
            <option value="dashboard">Dashboard</option>
            <option value="events">Events</option>
            <option value="alerts">Alerts</option>
            <option value="reports">Reports</option>
            <option value="admin/users">Admin users</option>
            <option value="admin/roles">Roles</option>
            <option value="users">Users (GDPR/LGPD erasure)</option>
            <option value="ai/briefing">AI briefing</option>
            <option value="auth">Auth (SSO)</option>
            <option value="config">Config</option>
            <option value="config/*">Config (all keys)</option>
            <option value="finance/chargeback">FinOps: Chargeback</option>
            <option value="finance/cost-centres">FinOps: Cost centres</option>
            <option value="finance/model-efficiency">FinOps: Model efficiency</option>
            <option value="highlights">Weekly Highlights</option>
            <option value="library">S&amp;C Board</option>
            <option value="retention">Data clean-up</option>
            <option value="audit log and alerts">Audit Log and alerts cleared</option>
            <option value="prompts">Prompt exports</option>
            <option value="user-data">Personal data exports</option>
            <option value="finance/spend-review">FinOps: Spend Review</option>
          </select>
          <select
            value={action}
            onChange={e => setAction(e.target.value)}
            aria-label="Action"
            className={B.select}
          >
            <option value="">All actions</option>
            <option value="READ">READ</option>
            <option value="WRITE">WRITE</option>
            <option value="DELETE">DELETE</option>
            <option value="EXPORT">EXPORT</option>
          </select>
          <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)}
            aria-label="From date" className={B.select} />
          <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)}
            aria-label="To date" className={B.select} />
          <button type="button" onClick={fetchLogs} className={B.primary}>
            Refresh
          </button>
          <button type="button" onClick={exportCsv} className={B.secondary}>
            Export CSV
          </button>
        </Toolbar>

        {loading ? (
          <Muted>Loading...</Muted>
        ) : state === 'failed' ? (
          <Notice tone="error" title="Couldn’t load this.">Try refreshing the page.</Notice>
        ) : rows.length === 0 ? (
          <Empty title="No access log entries found for these filters." />
        ) : (
          <Panel title="Access log" flush>
            <div className="overflow-x-auto">
              <table className={T.table}>
                <thead>
                  <tr className={T.headRow}>
                    <th scope="col" className={T.th}>Time</th>
                    <th scope="col" className={T.th}>Actor</th>
                    <th scope="col" className={T.th}>IP</th>
                    <th scope="col" className={T.th}>Resource</th>
                    <th scope="col" className={T.th}>Action</th>
                    <th scope="col" className={T.th}>Outcome</th>
                    <th scope="col" className={T.th}>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => (
                    <tr key={row.id} className={T.row}>
                      <td className={cx(T.tdMute, 'whitespace-nowrap text-[13px] tabular-nums')}>
                        {new Date(row.occurred_at * 1000).toLocaleString('en-GB')}
                      </td>
                      <td className={cx(T.td, 'text-[#0A0A0A]')}>{row.actor_email}</td>
                      <td className={cx(T.td, 'text-[13px] font-mono text-[#8F8F8F]')}>{row.actor_ip ?? 'not recorded'}</td>
                      <td className={cx(T.td, 'text-[#333333]')}>{row.resource}</td>
                      <td className={T.td}>
                        <Tag tone={
                          row.action === 'READ'   ? 'measured' :
                          row.action === 'WRITE'  ? 'warn'     :
                          row.action === 'DELETE' ? 'bad'      :
                          'neutral'
                        }>{row.action}</Tag>
                      </td>
                      <td className={T.td}>
                        <Pill tone={
                          row.outcome === 'success' ? 'good' :
                          row.outcome === 'denied'  ? 'bad'  : 'warn'
                        }>{row.outcome}</Pill>
                      </td>
                      <td className={cx(T.td, 'text-[13px] text-[#8F8F8F] truncate max-w-xs')} title={row.detail ?? ''}>
                        {row.detail ?? 'none'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PanelFoot>
              {rows.length >= 500 ? 'The latest 500 entries. Export CSV for all of them.' : `${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}`}
            </PanelFoot>
          </Panel>
        )}
      </PageBody>
    </>
  );
}
