// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The signed-in person's own two-factor sign-in: set up, recovery codes and turning it off.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Pill, B, cx } from '@/components/precision/ui';
import { DANGER_SOLID, FormField, Modal } from './parts';

export default function TwoFactorPanel({ initialEnabled }: { initialEnabled: boolean }) {
  const [mfaEnabled, setMfaEnabled] = useState(initialEnabled);
  const [mfaLoading, setMfaLoading] = useState(false);
  // Setup flow
  const [mfaSetupSecret, setMfaSetupSecret] = useState<string | null>(null);
  const [mfaQrDataUrl, setMfaQrDataUrl] = useState<string | null>(null);
  const [mfaSetupCode, setMfaSetupCode] = useState('');
  const [mfaSetupError, setMfaSetupError] = useState('');
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[] | null>(null);
  // Disable flow
  const [showDisableMfa, setShowDisableMfa] = useState(false);
  const [disableMfaPassword, setDisableMfaPassword] = useState('');

  const { showToast } = useToast();

  const handleBeginMfaSetup = async () => {
    setMfaLoading(true);
    setMfaSetupError('');
    try {
      const res = await fetch('/api/admin/mfa/setup');
      const data = await res.json();
      if (res.ok) {
        setMfaSetupSecret(data.secret);
        setMfaQrDataUrl(data.qrDataUrl);
        setMfaSetupCode('');
      } else {
        showToast(data.error || 'Could not start two-factor set-up', 'error');
      }
    } catch {
      showToast('Could not start two-factor set-up', 'error');
    } finally {
      setMfaLoading(false);
    }
  };

  const handleConfirmMfaSetup = async () => {
    if (!mfaSetupSecret) return;
    setMfaLoading(true);
    setMfaSetupError('');
    try {
      const res = await fetch('/api/admin/mfa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret: mfaSetupSecret, code: mfaSetupCode }),
      });
      const data = await res.json();
      if (res.ok) {
        setMfaEnabled(true);
        setMfaSetupSecret(null);
        setMfaQrDataUrl(null);
        setMfaSetupCode('');
        setMfaRecoveryCodes(data.recoveryCodes);
      } else {
        setMfaSetupError(data.message || 'Incorrect code. Please try again');
      }
    } catch {
      setMfaSetupError('Network error. Please try again');
    } finally {
      setMfaLoading(false);
    }
  };

  const handleDisableMfa = async () => {
    setMfaLoading(true);
    try {
      const res = await fetch('/api/admin/mfa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: disableMfaPassword }),
      });
      const data = await res.json();
      if (res.ok) {
        setMfaEnabled(false);
        setShowDisableMfa(false);
        setDisableMfaPassword('');
        showToast('Two-factor authentication disabled', 'success');
      } else {
        showToast(data.message || 'Could not turn off two-factor', 'error');
      }
    } catch {
      showToast('Could not turn off two-factor', 'error');
    } finally {
      setMfaLoading(false);
    }
  };

  return (
    <>
      {/* Two-Factor Authentication */}
      <Panel
        title="Two-factor authentication"
        subtitle="Protect your account with an authenticator app (Google Authenticator, Authy, 1Password)."
      >
        {/* Status row */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap">
            {mfaEnabled ? (
              <>
                <Pill tone="good">Enabled</Pill>
                <span className="text-[14px] text-[#4D4D4D]">Your account asks for a code when you sign in with a password. Single sign-on uses your provider&apos;s own checks.</span>
              </>
            ) : (
              <>
                <Pill tone="neutral">Not enabled</Pill>
                <span className="text-[14px] text-[#666666]">Ask for a code from an authenticator app when you sign in with a password.</span>
              </>
            )}
          </div>
          {mfaEnabled ? (
            <button
              type="button"
              onClick={() => { setShowDisableMfa(true); setDisableMfaPassword(''); }}
              className={B.danger}
            >
              Turn off two-factor
            </button>
          ) : (
            !mfaSetupSecret && (
              <button
                type="button"
                onClick={handleBeginMfaSetup}
                disabled={mfaLoading}
                className={B.primary}
              >
                {mfaLoading ? 'Loading...' : 'Turn on two-factor'}
              </button>
            )
          )}
        </div>

        {/* Setup flow — QR code + verification */}
        {mfaSetupSecret && mfaQrDataUrl && (
          <div className="mt-4 pt-4 border-t border-[#F2F2F2]">
            <p className="m-0 text-[14px] font-medium text-[#0A0A0A]">Scan this QR code</p>
            <p className="m-0 mt-0.5 mb-4 text-[13px] text-[#666666]">Open your authenticator app and scan the code below, then enter the 6-digit code to verify and enable.</p>
            <div className="flex flex-col sm:flex-row gap-6 items-start">
              <div className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={mfaQrDataUrl} alt="MFA QR code" className="w-40 h-40 rounded-[10px] border border-[#EAEAEA]" />
              </div>
              <div className="flex-1 min-w-0 flex flex-col gap-3 w-full">
                <div className="flex flex-col gap-1.5">
                  <span className="text-[14px] font-medium text-[#0A0A0A]">Manual entry key</span>
                  <code className="block text-[13px] text-[#4D4D4D] bg-[#FAFAFA] border border-[#EAEAEA] px-2.5 py-1.5 rounded-[10px] font-mono break-all">{mfaSetupSecret}</code>
                </div>
                <FormField label={<>Verification code <span className="text-[#B42318]">*</span></>}>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={mfaSetupCode}
                    onChange={e => { setMfaSetupCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setMfaSetupError(''); }}
                    className={cx(B.input, 'w-full max-w-xs tracking-widest font-mono')}
                    placeholder="000000"
                    maxLength={6}
                    autoFocus
                  />
                </FormField>
                {mfaSetupError && <p className="m-0 -mt-1 text-[13px] text-[#B42318]">{mfaSetupError}</p>}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleConfirmMfaSetup}
                    disabled={mfaLoading || mfaSetupCode.length < 6}
                    className={B.primary}
                  >
                    {mfaLoading ? 'Verifying...' : 'Verify & enable'}
                  </button>
                  <button
                    type="button"
                    onClick={() => { setMfaSetupSecret(null); setMfaQrDataUrl(null); setMfaSetupCode(''); setMfaSetupError(''); }}
                    className={B.secondary}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </Panel>

      {/* Recovery codes modal */}
      {mfaRecoveryCodes && (
        <Modal title="Save your recovery codes" labelId="recovery-codes-title" wide>
          <p className="m-0 mb-4 text-[13px] text-[#666666] leading-5">If you lose your authenticator device, enter one of these at sign-in instead of the 6-digit code. Each code can only be used once. <strong className="text-[#0A0A0A]">Save them now. They won&apos;t be shown again.</strong></p>
          <div className="grid grid-cols-2 gap-2 mb-5">
            {mfaRecoveryCodes.map(code => (
              <code key={code} className="text-[14px] font-mono bg-[#FAFAFA] px-3 py-2 rounded-[10px] text-center text-[#333333] border border-[#EAEAEA]">{code}</code>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setMfaRecoveryCodes(null)}
            className={cx(B.primary, 'w-full')}
          >
            I&apos;ve saved my recovery codes
          </button>
        </Modal>
      )}

      {/* Disable MFA modal */}
      {showDisableMfa && (
        <Modal
          title="Turn off two-factor"
          subtitle="Enter your password to confirm. You will then sign in with just your password."
          labelId="disable-mfa-title"
        >
          <div className="flex flex-col gap-3">
            <input
              type="password"
              autoComplete="new-password"
              autoFocus
              value={disableMfaPassword}
              onChange={e => setDisableMfaPassword(e.target.value)}
              className={cx(B.input, 'w-full')}
              placeholder="Your password"
              aria-label="Your password"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={handleDisableMfa}
                disabled={mfaLoading || !disableMfaPassword}
                className={DANGER_SOLID}
              >
                {mfaLoading ? 'Turning off...' : 'Turn off two-factor'}
              </button>
              <button
                type="button"
                onClick={() => { setShowDisableMfa(false); setDisableMfaPassword(''); }}
                className={B.secondary}
              >
                Cancel
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
