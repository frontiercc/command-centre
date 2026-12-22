// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the read-only metrics connector, its endpoints and its tokens.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, SubHead, Pill, Notice, Muted, T, B, cx } from '@/components/precision/ui';

export interface ConnectorToken {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
}

export interface ConnectorEndpoints {
  mcp: string;
  exportSummary: string;
  exportTrends: string;
  exportHealth: string;
}

export default function MetricsConnectorPanel({
  connectorTokens, connectorEndpoints, connectorLoading, connectorFailed, loadConnectorTokens,
}: {
  connectorTokens: ConnectorToken[]; connectorEndpoints: ConnectorEndpoints | null;
  connectorLoading: boolean; connectorFailed: boolean; loadConnectorTokens: () => void;
}) {
  const [connectorName, setConnectorName] = useState('');
  const [connectorMinting, setConnectorMinting] = useState(false);
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const { showToast } = useToast();

  const handleMintConnectorToken = async () => {
    const name = connectorName.trim();
    if (!name) {
      showToast('Enter a name for the token', 'error');
      return;
    }
    setConnectorMinting(true);
    try {
      const res = await fetch('/api/admin/connector-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      const data = await res.json();
      if (res.ok) {
        setMintedToken(data.token);
        setConnectorName('');
        loadConnectorTokens();
        showToast('Token minted', 'success');
      } else {
        showToast(data.error || 'Failed to mint token', 'error');
      }
    } catch {
      showToast('Failed to mint token', 'error');
    } finally {
      setConnectorMinting(false);
    }
  };

  const handleRevokeConnectorToken = async (id: string) => {
    setRevokingId(id);
    try {
      const res = await fetch(`/api/admin/connector-tokens?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.revoked) {
        showToast('Token revoked', 'success');
        loadConnectorTokens();
      } else {
        showToast(data.error || 'Token could not be revoked', 'error');
      }
    } catch {
      showToast('Failed to revoke token', 'error');
    } finally {
      setRevokingId(null);
      setConfirmRevokeId(null);
    }
  };

  const handleCopyToClipboard = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copied`, 'success');
    } catch {
      showToast('Copy failed. Select and copy manually', 'error');
    }
  };

  return (
    <Panel
      title="Metrics connector"
      subtitle="Read-only, org-level metrics for BI tools and Claude/MCP connectors, never per-person data."
      flush
    >
      {connectorLoading ? (
        <div className="p-4"><Muted>Loading...</Muted></div>
      ) : (
        <>
          {/* Endpoints */}
          {connectorEndpoints && (
            <div className="p-4">
              <SubHead>Endpoints</SubHead>
              <div className="flex flex-col gap-1.5">
                {([
                  ['MCP', connectorEndpoints.mcp],
                  ['Export: summary', connectorEndpoints.exportSummary],
                  ['Export: trends', connectorEndpoints.exportTrends],
                  ['Export: health', connectorEndpoints.exportHealth],
                ] as const).map(([label, url]) => (
                  <div key={label} className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2 text-[14px]">
                    <span className="text-[#666666] sm:w-36 shrink-0">{label}</span>
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <code className="flex-1 min-w-0 px-2 py-1 bg-[#FAFAFA] border border-[#EAEAEA] rounded-[6px] text-[13px] font-mono text-[#333333] overflow-x-auto whitespace-nowrap">
                        {url}
                      </code>
                      <button
                        type="button"
                        onClick={() => handleCopyToClipboard(url, label)}
                        aria-label={`Copy ${label} URL`}
                        className={cx(B.secondary, 'shrink-0')}
                      >
                        Copy
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Newly minted token: shown once */}
          {mintedToken && (
            <div className={cx('px-4 pb-4', !connectorEndpoints && 'pt-4')}>
              <Notice tone="warn" title="Copy this token now, it will not be shown again.">
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <code className="flex-1 min-w-0 px-2 py-1.5 bg-white border border-[#F5D9A8] rounded-[6px] text-[13px] font-mono text-[#0A0A0A] overflow-x-auto whitespace-nowrap">
                    {mintedToken}
                  </code>
                  <button
                    type="button"
                    onClick={() => handleCopyToClipboard(mintedToken, 'Token')}
                    className={cx(B.primary, 'shrink-0')}
                  >
                    Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => setMintedToken(null)}
                    className={cx(B.secondary, 'shrink-0')}
                  >
                    Dismiss
                  </button>
                </div>
              </Notice>
            </div>
          )}

          {/* Mint form */}
          <div className={cx('px-4 py-3 flex flex-wrap items-end gap-2', (connectorEndpoints || mintedToken) && 'border-t border-[#F2F2F2]')}>
            <div className="flex flex-col gap-1.5 flex-1 min-w-[200px]">
              <label htmlFor="connector-token-name" className="text-[14px] font-medium text-[#0A0A0A]">New token name</label>
              <input
                id="connector-token-name"
                type="text"
                value={connectorName}
                onChange={(e) => setConnectorName(e.target.value)}
                className={cx(B.input, 'w-full')}
                placeholder="e.g. Looker BI connector"
                maxLength={100}
              />
            </div>
            <button
              type="button"
              onClick={handleMintConnectorToken}
              disabled={connectorMinting || !connectorName.trim()}
              className={B.primary}
            >
              {connectorMinting ? 'Minting...' : 'Mint token'}
            </button>
          </div>

          {/* Token table */}
          {connectorFailed ? (
            <div className="px-4 py-3 border-t border-[#F2F2F2]">
              <Notice tone="error" action={<button type="button" onClick={loadConnectorTokens} className={B.secondary}>Try again</button>}>
                Couldn&apos;t load the connector tokens.
              </Notice>
            </div>
          ) : connectorTokens.length === 0 ? (
            <div className="px-4 py-3 border-t border-[#F2F2F2]">
              <Muted>No connector tokens yet. Mint one above to connect a BI tool or MCP client.</Muted>
            </div>
          ) : (
            <div className="overflow-x-auto border-t border-[#EAEAEA]">
              <table className={T.table}>
                <thead>
                  <tr className={T.headRow}>
                    <th scope="col" className={T.th}>Name</th>
                    <th scope="col" className={T.th}>Created</th>
                    <th scope="col" className={T.th}>Last used</th>
                    <th scope="col" className={T.th}>Status</th>
                    <th scope="col" className={T.thRight}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {connectorTokens.map((t) => (
                    <tr key={t.id} className={T.row}>
                      <td className={cx(T.td, 'font-medium text-[#0A0A0A]')}>{t.name}</td>
                      <td className={cx(T.tdMute, 'tabular-nums whitespace-nowrap')}>{new Date(t.createdAt * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                      <td className={cx(T.tdMute, 'tabular-nums whitespace-nowrap')}>
                        {t.lastUsedAt ? new Date(t.lastUsedAt * 1000).toLocaleString() : 'Never'}
                      </td>
                      <td className={T.td}>
                        {t.revokedAt ? <Pill tone="bad">Revoked</Pill> : <Pill tone="good">Active</Pill>}
                      </td>
                      <td className={cx(T.td, 'text-right whitespace-nowrap')}>
                        {!t.revokedAt && (
                          confirmRevokeId === t.id ? (
                            <span className="inline-flex items-center gap-2">
                              <span className="text-[13px] text-[#666666]">Revoke?</span>
                              <button
                                type="button"
                                onClick={() => handleRevokeConnectorToken(t.id)}
                                disabled={revokingId === t.id}
                                className={B.danger}
                              >
                                {revokingId === t.id ? 'Revoking...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRevokeId(null)}
                                className={B.secondary}
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmRevokeId(t.id)}
                              className={B.danger}
                            >
                              Revoke
                            </button>
                          )
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Panel>
  );
}
