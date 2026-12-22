// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the connectivity checks and the database check.
import { useState } from 'react';
import { Panel, SubHead, Pill, Notice, Muted, T, B, cx } from '@/components/precision/ui';

type CheckStatus = 'idle' | 'running' | 'pass' | 'fail' | 'info';

interface DiagCheck {
  name: string;
  endpoint: string;
  status: CheckStatus;
  ms: number | null;
  detail: string;
  /** Custom check logic — when present, the runner calls this instead of generically fetching `endpoint`. */
  run?: () => Promise<{ status: CheckStatus; ms: number | null; detail: string }>;
}

function timeAgo(ts: number): string {
  const s = Math.floor(Date.now() / 1000) - ts;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

async function runOtelIngestionCheck(): Promise<{ status: CheckStatus; ms: number | null; detail: string }> {
  const start = performance.now();
  try {
    const res = await fetch('/api/db/stats');
    const ms = Math.round(performance.now() - start);
    if (!res.ok) return { status: 'fail', ms, detail: `HTTP ${res.status}` };
    const data = await res.json();
    const latest = data.latestOtelEventAt;
    if (latest === null || latest === undefined) {
      return { status: 'info', ms, detail: 'No OTel data yet' };
    }
    const ageSeconds = Math.floor(Date.now() / 1000) - Number(latest);
    if (ageSeconds <= 86400) {
      return { status: 'pass', ms, detail: `last event ${timeAgo(Number(latest))}` };
    }
    return { status: 'fail', ms, detail: `Stale: last event ${timeAgo(Number(latest))}` };
  } catch (err) {
    return { status: 'fail', ms: null, detail: err instanceof Error ? err.message : 'Network error' };
  }
}

function makeApiKeyCheck(configKey: 'complianceAccessKey' | 'anthropicAnalyticsApiKey' | 'anthropicAdminApiKey') {
  return async (): Promise<{ status: CheckStatus; ms: number | null; detail: string }> => {
    const start = performance.now();
    try {
      const configRes = await fetch('/api/config');
      if (!configRes.ok) return { status: 'fail', ms: Math.round(performance.now() - start), detail: `HTTP ${configRes.status}` };
      const configData = await configRes.json();
      if (!configData[configKey]) {
        return { status: 'info', ms: null, detail: 'Not configured' };
      }
      const res = await fetch('/api/config/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: configKey }),
      });
      const ms = Math.round(performance.now() - start);
      const data = await res.json();
      if (data.ok) return { status: 'pass', ms, detail: 'Key valid' };
      return { status: 'fail', ms, detail: data.error || 'Key test failed' };
    } catch (err) {
      return { status: 'fail', ms: null, detail: err instanceof Error ? err.message : 'Network error' };
    }
  };
}

const INITIAL_CHECKS: DiagCheck[] = [
  { name: 'Hub health', endpoint: '/api/health', status: 'idle', ms: null, detail: '' },
  { name: 'Data pipeline', endpoint: '/api/dashboard', status: 'idle', ms: null, detail: '' },
  { name: 'Database stats', endpoint: '/api/db/stats', status: 'idle', ms: null, detail: '' },
  { name: 'OTel ingestion', endpoint: '#otel-ingestion', status: 'idle', ms: null, detail: '', run: runOtelIngestionCheck },
  { name: 'Compliance API key', endpoint: '#compliance-api-key', status: 'idle', ms: null, detail: '', run: makeApiKeyCheck('complianceAccessKey') },
  { name: 'Analytics API key', endpoint: '#analytics-api-key', status: 'idle', ms: null, detail: '', run: makeApiKeyCheck('anthropicAnalyticsApiKey') },
  { name: 'Admin API key', endpoint: '#admin-api-key', status: 'idle', ms: null, detail: '', run: makeApiKeyCheck('anthropicAdminApiKey') },
];

export default function DiagnosticsPanel() {
  const [diagChecks, setDiagChecks] = useState<DiagCheck[]>(INITIAL_CHECKS);
  const [diagRunning, setDiagRunning] = useState(false);
  const [integrityRunning, setIntegrityRunning] = useState(false);
  const [integrityResult, setIntegrityResult] = useState<string | null>(null);

  const handleRunDiagnostics = async () => {
    setDiagRunning(true);
    // Reset all to running
    setDiagChecks(INITIAL_CHECKS.map(c => ({ ...c, status: 'running' })));

    const results: DiagCheck[] = [];
    for (const check of INITIAL_CHECKS) {
      if (check.run) {
        const { status, ms, detail } = await check.run();
        results.push({ ...check, status, ms, detail });
      } else {
        const start = performance.now();
        try {
          const res = await fetch(check.endpoint);
          const elapsed = Math.round(performance.now() - start);
          if (res.ok) {
            results.push({ ...check, status: 'pass', ms: elapsed, detail: `${res.status} OK` });
          } else {
            results.push({ ...check, status: 'fail', ms: elapsed, detail: `HTTP ${res.status}` });
          }
        } catch (err) {
          const elapsed = Math.round(performance.now() - start);
          results.push({
            ...check,
            status: 'fail',
            ms: elapsed,
            detail: err instanceof Error ? err.message : 'Network error',
          });
        }
      }
      // Update state incrementally so user sees results as they arrive
      setDiagChecks(prev => {
        const updated = [...prev];
        const idx = updated.findIndex(c => c.endpoint === check.endpoint);
        if (idx !== -1) updated[idx] = results[results.length - 1];
        return updated;
      });
    }

    setDiagRunning(false);
  };

  const handleIntegrityCheck = async () => {
    setIntegrityRunning(true);
    setIntegrityResult(null);
    try {
      const start = performance.now();
      const res = await fetch('/api/db/stats');
      const elapsed = Math.round(performance.now() - start);
      if (res.ok) {
        const data = await res.json();
        const sizeMb = (Number(data.fileSizeBytes) / 1024 / 1024).toFixed(2);
        setIntegrityResult(
          `OK (${elapsed}ms). DB size: ${sizeMb} MB, users: ${data.userCount}, chat: ${Number(data.chatCount).toLocaleString()}, code: ${Number(data.codeCount).toLocaleString()}, cowork: ${Number(data.coworkOnlyCount).toLocaleString()}${Number(data.chatgptCount) > 0 || Number(data.codexCount) > 0 ? `, ChatGPT: ${Number(data.chatgptCount).toLocaleString()}, Codex: ${Number(data.codexCount).toLocaleString()}` : ''}, events: ${Number(data.otelCount).toLocaleString()}`
        );
      } else {
        setIntegrityResult("Couldn't run the check. Try again.");
      }
    } catch (err) {
      setIntegrityResult(`Error: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setIntegrityRunning(false);
    }
  };

  const statusBadge = (status: CheckStatus) => {
    if (status === 'idle') return <span className="text-[#B3B3B3] text-[13px]">not run</span>;
    if (status === 'running') return <span className="text-[#1F6F8B] text-[13px] animate-pulse">Running…</span>;
    if (status === 'pass') return <Pill tone="good">Pass</Pill>;
    if (status === 'info') return <Pill tone="neutral">Info</Pill>;
    return <Pill tone="bad">Fail</Pill>;
  };

  return (
    <Panel
      title="Diagnostics"
      flush
      right={
        <button type="button" onClick={handleRunDiagnostics} disabled={diagRunning} className={B.primary}>
          {diagRunning ? 'Running checks…' : 'Run diagnostics'}
        </button>
      }
    >
      {/* Connectivity checks */}
      <div className="px-4 pt-4 pb-2">
        <SubHead>Connectivity checks</SubHead>
        <Muted>Runs a sequence of requests to verify that all core API endpoints are reachable and responding correctly.</Muted>
      </div>
      <div className="overflow-x-auto">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th scope="col" className={T.th}>Check</th>
              <th scope="col" className={T.th}>Status</th>
              <th scope="col" className={T.thRight}>Time</th>
              <th scope="col" className={T.th}>Detail</th>
            </tr>
          </thead>
          <tbody>
            {diagChecks.map(check => (
              <tr key={check.endpoint} className={T.row}>
                <td className={cx(T.td, 'font-medium text-[#0A0A0A]')}>{check.name}</td>
                <td className={T.td}>{statusBadge(check.status)}</td>
                <td className={cx(T.tdRight, 'text-[#666666]')}>
                  {check.ms !== null ? `${check.ms}ms` : 'not run'}
                </td>
                <td className={cx(T.td, 'text-[13px] text-[#8F8F8F]')}>{check.detail || 'none'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Database integrity check (PostgreSQL) */}
      <div className="p-4 border-t border-[#EAEAEA] flex flex-col gap-3">
        <div>
          <SubHead>Database integrity check</SubHead>
          <Muted>Verifies database accessibility by fetching current stats. Confirms the database is reachable and returns its size and row counts.</Muted>
        </div>

        {integrityResult && (
          <Notice tone={integrityResult.startsWith('OK') ? 'success' : 'error'}>
            <span className="font-mono text-[13px] break-words">{integrityResult}</span>
          </Notice>
        )}

        <div>
          <button type="button" onClick={handleIntegrityCheck} disabled={integrityRunning} className={B.secondary}>
            {integrityRunning ? 'Checking…' : 'Run integrity check'}
          </button>
        </div>
      </div>
    </Panel>
  );
}
