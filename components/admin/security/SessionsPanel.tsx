// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Who is signed in now, with a button to end any session.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Muted, T, B, cx } from '@/components/precision/ui';
import { RolePill, relativeTime, type ActiveSession } from './parts';

export default function SessionsPanel({ initialSessions }: { initialSessions: ActiveSession[] }) {
  const [activeSessions, setActiveSessions] = useState<ActiveSession[]>(initialSessions);
  const [revokingSession, setRevokingSession] = useState<string | null>(null);
  const { showToast } = useToast();

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingSession(sessionId);
    try {
      const res = await fetch('/api/admin/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      if (res.ok) {
        setActiveSessions(prev => prev.filter(s => s.id !== sessionId));
        showToast('Session revoked', 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to revoke session', 'error');
      }
    } catch {
      showToast('Failed to revoke session', 'error');
    } finally {
      setRevokingSession(null);
    }
  };

  return (
    <Panel title="Active sessions" subtitle="All currently signed-in users. Revoke any session immediately." flush>
      {activeSessions.length === 0 ? (
        <div className="p-4"><Muted>No active sessions.</Muted></div>
      ) : (
        <div className="overflow-x-auto">
          <table className={T.table}>
            <thead>
              <tr className={T.headRow}>
                <th className={T.th}>User</th>
                <th className={T.th}>Role</th>
                <th className={T.th}>Signed in</th>
                <th className={T.th}>Expires</th>
                <th className={T.th}>IP</th>
                <th className={T.thRight}>Action</th>
              </tr>
            </thead>
            <tbody>
              {activeSessions.map(s => (
                <tr key={s.id} className={T.row}>
                  <td className={cx(T.td, 'text-[#0A0A0A]')}>
                    <div className="font-medium">
                      {s.displayName || s.email}
                      {s.isCurrent && (
                        <span className="ml-1.5 text-[13px] text-[#1A7F37] font-medium">(you)</span>
                      )}
                    </div>
                    {s.displayName && (
                      <div className="text-[13px] text-[#8F8F8F] mt-0.5">{s.email}</div>
                    )}
                  </td>
                  <td className={T.td}>
                    <RolePill role={s.role} label={s.roleName} />
                  </td>
                  <td className={cx(T.tdMute, 'text-[13px] whitespace-nowrap')}>{relativeTime(s.createdAt)}</td>
                  <td className={cx(T.tdMute, 'text-[13px] whitespace-nowrap tabular-nums')}>
                    {new Date(s.expiresAt * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}
                  </td>
                  <td className={cx(T.tdMute, 'text-[13px] font-mono')}>{s.ipAddress || 'not recorded'}</td>
                  <td className={T.tdRight}>
                    {s.isCurrent ? (
                      <span className="text-[13px] text-[#8F8F8F]">Current</span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleRevokeSession(s.id)}
                        disabled={revokingSession === s.id}
                        className={B.danger}
                      >
                        {revokingSession === s.id ? 'Revoking...' : 'Revoke'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
