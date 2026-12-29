// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import { Panel, Muted, B, cx } from '@/components/precision/ui';
import { SaveMsg } from '@/components/admin/precision-admin';

interface TeamBaseline {
  teamId: string;
  teamName: string;
  baselineProcessCount: number | null;
  suggestion: number;
  confirmedCapabilities: number;
}

export default function PsrBaselines({ isAdmin = true }: { isAdmin?: boolean }) {
  const [teams, setTeams] = useState<TeamBaseline[]>([]);
  const [loading, setLoading] = useState(isAdmin);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  // The baselines route is admin-only; a manager sees why, not "No departments",
  // and the page doesn't ask for what it would be refused.
  const [forbidden, setForbidden] = useState(!isAdmin);

  function load() {
    setLoading(true);
    fetch('/api/admin/pulse/psr-baselines')
      .then(r => {
        if (r.status === 403) { setForbidden(true); return Promise.reject(); }
        return r.ok ? r.json() : Promise.reject();
      })
      .then(d => {
        const rows: TeamBaseline[] = d.teams ?? [];
        setTeams(rows);
        setDrafts(
          Object.fromEntries(
            rows.map(t => [t.teamId, t.baselineProcessCount === null ? '' : String(t.baselineProcessCount)])
          )
        );
      })
      .catch(() => setTeams([]))
      .finally(() => setLoading(false));
  }

  // The page learns the role after it loads, so follow it rather than read it once.
  useEffect(() => {
    setForbidden(!isAdmin);
    if (isAdmin) load(); else setLoading(false);
  }, [isAdmin]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSave(teamId: string) {
    setSaving(teamId);
    setMsg(m => ({ ...m, [teamId]: '' }));
    const raw = drafts[teamId];
    const baselineProcessCount = raw === '' || raw === undefined ? null : Number(raw);
    try {
      const res = await fetch('/api/admin/pulse/psr-baselines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId, baselineProcessCount }),
      });
      if (!res.ok) throw new Error("Couldn't save. Try again.");
      setMsg(m => ({ ...m, [teamId]: 'Saved' }));
      setTimeout(() => setMsg(m => ({ ...m, [teamId]: '' })), 2000);
      load();
    } catch {
      setMsg(m => ({ ...m, [teamId]: 'Save failed' }));
    } finally {
      setSaving(null);
    }
  }

  return (
    <Panel title="Process baselines" flush>
      <p className="m-0 px-4 pt-3 pb-3 text-[13px] text-[#666666] leading-5">
        How many recurring processes each department could hand to AI, kept here for reference: no figure
        on any page uses it. The suggestion is the number of different kinds of work the department did
        in the last 30 days.
      </p>

      {loading ? (
        <div className="px-4 pb-4"><Muted>Loading…</Muted></div>
      ) : forbidden ? (
        <div className="px-4 pb-4"><Muted>Process baselines are set by an admin.</Muted></div>
      ) : teams.length === 0 ? (
        <div className="px-4 pb-4">
          <Muted>
            No departments yet. A department appears here once somebody is in it.
          </Muted>
        </div>
      ) : (
        <div>
          {teams.map(t => (
            <div key={t.teamId} className="px-4 py-3 border-t border-[#F2F2F2]">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <p className="m-0 text-[14px] font-medium text-[#0A0A0A]">{t.teamName}</p>
                  <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F] tabular-nums">
                    Suggested from your data: {t.suggestion} kinds of work in the last 30 days
                    {t.confirmedCapabilities > 0 && ` · ${t.confirmedCapabilities.toLocaleString('en-GB')} confirmed ${t.confirmedCapabilities === 1 ? 'new way of working' : 'new ways of working'}`}
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={drafts[t.teamId] ?? ''}
                    onChange={e => setDrafts(d => ({ ...d, [t.teamId]: e.target.value }))}
                    placeholder="Not set"
                    aria-label={`Baseline process count for ${t.teamName}`}
                    className={cx(B.input, 'w-24 tabular-nums')}
                  />
                  <button
                    type="button"
                    onClick={() => setDrafts(d => ({ ...d, [t.teamId]: String(t.suggestion) }))}
                    className={B.secondary}
                  >
                    Use suggestion
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSave(t.teamId)}
                    disabled={saving === t.teamId}
                    className={B.primary}
                  >
                    {saving === t.teamId ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </div>
              {msg[t.teamId] && (
                <p className="m-0 mt-2"><SaveMsg msg={msg[t.teamId]} ok={msg[t.teamId] === 'Saved'} /></p>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
