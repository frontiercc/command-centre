// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The mail server password reset emails go through.
import { useState } from 'react';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { FormField, type LoadedConfig } from './parts';

export default function SmtpPanel({ config }: { config: LoadedConfig }) {
  const [smtpHost, setSmtpHost] = useState(String(config.smtpHost || ''));
  const [smtpPort, setSmtpPort] = useState(String(config.smtpPort || '587'));
  const [smtpUser, setSmtpUser] = useState(String(config.smtpUser || ''));
  const [smtpPassword, setSmtpPassword] = useState(String(config.smtpPassword || ''));
  const [smtpFromAddress, setSmtpFromAddress] = useState(String(config.smtpFromAddress || ''));
  const [smtpFromName, setSmtpFromName] = useState(String(config.smtpFromName || ''));
  const [savingSmtp, setSavingSmtp] = useState(false);

  const { showToast } = useToast();

  const handleSaveSmtp = async () => {
    setSavingSmtp(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          smtpHost,
          smtpPort,
          smtpUser,
          smtpPassword,
          smtpFromAddress,
          smtpFromName,
        }),
      });
      if (res.ok) {
        showToast('SMTP settings saved', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save SMTP settings', 'error');
      }
    } catch {
      showToast('Failed to save SMTP settings', 'error');
    } finally {
      setSavingSmtp(false);
    }
  };

  return (
    <Panel title="Email (SMTP)" flush>
      <p className="m-0 px-4 pt-3 text-[13px] text-[#666666] leading-5">
        Required for password reset emails. Use any SMTP provider: your domain host, Resend, Postmark, etc. Port 587 (TLS) is recommended.
      </p>
      <div className="px-4 py-4 flex flex-col gap-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2">
            <FormField label="SMTP host">
              <input
                type="text"
                value={smtpHost}
                onChange={e => setSmtpHost(e.target.value)}
                className={cx(B.input, 'w-full')}
                placeholder="smtp.example.com"
              />
            </FormField>
          </div>
          <FormField label="Port">
            <input
              type="text"
              value={smtpPort}
              onChange={e => setSmtpPort(e.target.value)}
              className={cx(B.input, 'w-full')}
              placeholder="587"
            />
          </FormField>
        </div>
        <FormField label="SMTP username">
          <input
            type="text"
            autoComplete="off"
            value={smtpUser}
            onChange={e => setSmtpUser(e.target.value)}
            className={cx(B.input, 'w-full')}
            placeholder="user@example.com"
          />
        </FormField>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="smtp-password" className="text-[14px] font-medium text-[#0A0A0A]">SMTP password</label>
          <div className="flex gap-2">
            <input
              id="smtp-password"
              type="password"
              autoComplete="new-password"
              value={smtpPassword}
              onChange={e => setSmtpPassword(e.target.value)}
              className={cx(B.input, 'flex-1 min-w-0')}
              placeholder="••••••••"
            />
            <SecretRemoveButton
              configKey="smtpPassword"
              label="SMTP password"
              hasValue={smtpPassword.length > 0}
              onRemoved={() => setSmtpPassword('')}
            />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField label="From address">
            <input
              type="email"
              value={smtpFromAddress}
              onChange={e => setSmtpFromAddress(e.target.value)}
              className={cx(B.input, 'w-full')}
              placeholder="noreply@example.com"
            />
          </FormField>
          <FormField label="From name">
            <input
              type="text"
              value={smtpFromName}
              onChange={e => setSmtpFromName(e.target.value)}
              className={cx(B.input, 'w-full')}
              placeholder="Frontier Command Centre"
            />
          </FormField>
        </div>
      </div>
      <div className="px-4 py-3 border-t border-[#F2F2F2]">
        <button
          type="button"
          onClick={handleSaveSmtp}
          disabled={savingSmtp}
          className={B.primary}
        >
          {savingSmtp ? 'Saving...' : 'Save SMTP settings'}
        </button>
      </div>
    </Panel>
  );
}
