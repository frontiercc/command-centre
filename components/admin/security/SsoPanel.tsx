// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Single sign-on, and the department sync that follows the same provider.
import { useState } from 'react';
import DepartmentSyncPanel from '@/components/admin/DepartmentSyncPanel';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { FormField, Switch, testButtonClass, type LoadedConfig, type TestStatus } from './parts';

export default function SsoPanel({ config, onSaved }: {
  config: LoadedConfig;
  /** Told the redirect base URL once it is saved. */
  onSaved?: (redirectBaseUrl: string) => void;
}) {
  const [ssoEnabled, setSsoEnabled] = useState(Boolean(config.ssoEnabled));
  const [ssoIssuerUrl, setSsoIssuerUrl] = useState(String(config.ssoIssuerUrl || ''));
  const [ssoClientId, setSsoClientId] = useState(String(config.ssoClientId || ''));
  const [ssoClientSecret, setSsoClientSecret] = useState(String(config.ssoClientSecret || ''));
  const [ssoProviderLabel, setSsoProviderLabel] = useState(String(config.ssoProviderLabel || 'SSO'));
  const [ssoRedirectBaseUrl, setSsoRedirectBaseUrl] = useState(String(config.ssoRedirectBaseUrl || ''));
  const [savingSso, setSavingSso] = useState(false);
  const [ssoSaveCount, setSsoSaveCount] = useState(0);
  const [ssoTestStatus, setSsoTestStatus] = useState<TestStatus>('idle');
  const [ssoTestMessage, setSsoTestMessage] = useState('');

  const { showToast } = useToast();

  const handleSaveSso = async () => {
    setSavingSso(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ssoEnabled: ssoEnabled ? 'true' : 'false',
          ssoIssuerUrl,
          ssoClientId,
          ssoClientSecret,
          ssoProviderLabel,
          ssoRedirectBaseUrl,
        }),
      });
      if (res.ok) {
        showToast('SSO settings saved', 'success');
        setSsoSaveCount(n => n + 1);
        onSaved?.(ssoRedirectBaseUrl);
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save SSO settings', 'error');
      }
    } catch {
      showToast('Failed to save SSO settings', 'error');
    } finally {
      setSavingSso(false);
    }
  };

  const handleTestSso = async () => {
    setSsoTestStatus('testing');
    setSsoTestMessage('');
    try {
      const isUnchangedMask = ssoClientSecret.includes('••••••••');
      const res = await fetch('/api/admin/sso-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issuerUrl: ssoIssuerUrl || undefined,
          clientId: ssoClientId || undefined,
          clientSecret: isUnchangedMask ? undefined : (ssoClientSecret || undefined),
        }),
      });
      const result = await res.json();
      setSsoTestStatus(result.ok ? 'success' : 'error');
      setSsoTestMessage(result.ok ? (result.issuer || 'Connected') : (result.error || 'Connection failed'));
    } catch {
      setSsoTestStatus('error');
      setSsoTestMessage('Connection failed');
    }
    setTimeout(() => setSsoTestStatus('idle'), 8000);
  };

  return (
    <>
      {/* Single Sign-On (OIDC) */}
      <Panel title="Single sign-on (OIDC)" flush>
        <p className="m-0 px-4 pt-3 text-[13px] text-[#666666] leading-5">
          Let users sign in via your identity provider. Works with OpenID Connect providers; tested with Google Workspace and Microsoft Entra ID. For Entra, add the optional ID token claims email and xms_edov to the app registration. Only pre-provisioned accounts with SSO enabled can log in this way (see the SSO column in the Users table above). Password login always remains available as a fallback.
        </p>
        <div className="flex items-start gap-4 px-4 py-3">
          <div className="flex-1 min-w-0 flex flex-col gap-0.5">
            <span className="text-[14px] font-medium text-[#0A0A0A]">Enable SSO</span>
            <span className="text-[13px] text-[#666666]">Shows the SSO button on the login page and activates the callback route.</span>
          </div>
          <Switch
            checked={ssoEnabled}
            onChange={() => setSsoEnabled(v => !v)}
            label="Enable SSO"
          />
        </div>

        <div className="px-4 py-4 border-t border-[#F2F2F2] flex flex-col gap-4">
          <FormField label="Issuer URL">
            <input
              type="text"
              value={ssoIssuerUrl}
              onChange={e => setSsoIssuerUrl(e.target.value)}
              className={cx(B.input, 'w-full')}
              placeholder="https://accounts.google.com"
            />
          </FormField>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField label="Client ID">
              <input
                type="text"
                value={ssoClientId}
                onChange={e => setSsoClientId(e.target.value)}
                className={cx(B.input, 'w-full')}
                placeholder="Client ID from your IdP app registration"
              />
            </FormField>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="sso-client-secret" className="text-[14px] font-medium text-[#0A0A0A]">Client secret</label>
              <div className="flex gap-2">
                <input
                  id="sso-client-secret"
                  type="password"
                  autoComplete="new-password"
                  value={ssoClientSecret}
                  onChange={e => setSsoClientSecret(e.target.value)}
                  className={cx(B.input, 'flex-1 min-w-0')}
                  placeholder="••••••••"
                />
                <SecretRemoveButton
                  configKey="ssoClientSecret"
                  label="SSO client secret"
                  hasValue={ssoClientSecret.length > 0}
                  onRemoved={() => setSsoClientSecret('')}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <FormField
              label="Provider label"
              hint={<>Shown on the login button: &quot;Sign in with {ssoProviderLabel || 'SSO'}&quot;.</>}
            >
              <input
                type="text"
                value={ssoProviderLabel}
                onChange={e => setSsoProviderLabel(e.target.value)}
                className={cx(B.input, 'w-full')}
                placeholder="Google, Okta, Microsoft…"
              />
            </FormField>
            <FormField label="Redirect base URL">
              <input
                type="text"
                value={ssoRedirectBaseUrl}
                onChange={e => setSsoRedirectBaseUrl(e.target.value)}
                className={cx(B.input, 'w-full')}
                placeholder="https://ccc.example.com"
              />
            </FormField>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[14px] font-medium text-[#0A0A0A]">Callback URI (register this with your IdP)</span>
            <code className="block text-[13px] text-[#4D4D4D] bg-[#FAFAFA] px-2.5 py-1.5 rounded-[10px] font-mono break-all border border-[#EAEAEA]">
              {ssoRedirectBaseUrl ? `${ssoRedirectBaseUrl.replace(/\/$/, '')}/api/auth/sso/callback` : '(set a redirect base URL above)'}
            </code>
          </div>
        </div>

        <div className="flex items-center gap-3 flex-wrap px-4 py-3 border-t border-[#F2F2F2]">
          <button
            type="button"
            onClick={handleSaveSso}
            disabled={savingSso}
            className={B.primary}
          >
            {savingSso ? 'Saving...' : 'Save SSO settings'}
          </button>
          <button
            type="button"
            onClick={handleTestSso}
            disabled={ssoTestStatus === 'testing'}
            className={testButtonClass(ssoTestStatus)}
          >
            {ssoTestStatus === 'testing' ? 'Testing...' : ssoTestStatus === 'success' ? 'Connected' : ssoTestStatus === 'error' ? 'Failed' : 'Test connection'}
          </button>
          {ssoTestMessage && (
            <span className={cx('text-[13px]', ssoTestStatus === 'error' ? 'text-[#B42318]' : 'text-[#666666]')}>
              {ssoTestMessage}
            </span>
          )}
        </div>
      </Panel>

      {/* Department sync: follows the single sign-on provider above (Microsoft Entra ID today) */}
      <DepartmentSyncPanel reloadKey={ssoSaveCount} />
    </>
  );
}
