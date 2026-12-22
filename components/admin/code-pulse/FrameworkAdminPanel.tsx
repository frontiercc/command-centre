// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Framework tab: Dev Framework Alignment and its DX connection.
import { useEffect, useState } from 'react';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { ToggleRow, Field } from '@/components/admin/precision-admin';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import { PanelActions } from './parts';

export default function FrameworkAdminPanel() {
  const [enabled, setEnabled] = useState(false);
  const [mock, setMock] = useState(false);
  const [instanceUrl, setInstanceUrl] = useState('');
  const [token, setToken] = useState('');
  const [tokenConfigured, setTokenConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();

  const load = () =>
    getJson<Record<string, string | boolean | undefined>>('/api/config')
      .then(c => {
        setEnabled(c.dxFrameworkEnabled === true || c.dxFrameworkEnabled === 'true');
        setMock(c.dxFrameworkMock === 'true');
        setInstanceUrl(String(c.dxInstanceUrl || ''));
        setTokenConfigured(!!c.dxApiKey);
        setLoaded(true);
      })
      .catch(() => {})
      .finally(() => setLoading(false));

  const retryLoad = () => {
    setRetrying(true);
    load().finally(() => setRetrying(false));
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const body: Record<string, string> = {
        dxFrameworkEnabled: enabled ? 'true' : 'false',
        dxFrameworkMock: mock ? 'true' : 'false',
        dxInstanceUrl: instanceUrl.trim(),
      };
      if (token.trim()) body.dxApiKey = token.trim();
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      showToast('Dev Framework Alignment settings saved', 'success');
      if (token.trim()) setTokenConfigured(true);
      setToken('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <LoadingSpinner />;
  if (!loaded) return <LoadFailed onRetry={retryLoad} retrying={retrying} />;

  return (
    <Panel
      title="Dev Framework Alignment"
      subtitle="Live DX read is not yet verified against a real workspace: the DEMO overlay is the current demo path."
      flush
    >
      <ToggleRow
        first
        label="Enable Dev Framework Alignment"
        hint="Turns the surface on org-wide."
        checked={enabled}
        onChange={setEnabled}
      />
      <ToggleRow
        label="Show DEMO overlay"
        hint="Illustrative getDX-shaped data for demoing the surface before a live workspace is connected."
        checked={mock}
        onChange={setMock}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-4 py-4 border-t border-[#F2F2F2]">
        <Field label="DX instance URL">
          <input
            value={instanceUrl}
            onChange={e => setInstanceUrl(e.target.value)}
            placeholder="https://yourcompany.getdx.net"
            className={cx(B.input, 'w-full')}
          />
        </Field>

        <div className="flex items-end gap-2 min-w-0">
          <Field label="DX API token" className="flex-1">
            <input
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder={tokenConfigured ? 'Token configured. Paste to replace' : 'Read-scoped org token'}
              className={cx(B.input, 'w-full')}
            />
          </Field>
          <SecretRemoveButton
            configKey="dxApiKey"
            label="DX API token"
            hasValue={tokenConfigured}
            onRemoved={() => { setTokenConfigured(false); setToken(''); }}
          />
        </div>
      </div>

      <PanelActions>
        <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </PanelActions>
    </Panel>
  );
}
