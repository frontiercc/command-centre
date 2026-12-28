// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The forms that save stored settings. Shown only once those settings have loaded: a form filled
// with blanks would save the blanks, switching single sign-on off.
import { useState } from 'react';
import { LoadFailed } from '@/components/admin/load-settings';
import ApiKeysForm from './ApiKeysForm';
import SmtpPanel from './SmtpPanel';
import SsoPanel from './SsoPanel';
import type { LoadedConfig } from './parts';

export default function SettingsForms({ config, retrying, onRetry }: {
  config: LoadedConfig | null; retrying: boolean; onRetry: () => void;
}) {
  const [savedRedirect, setSavedRedirect] = useState<string | null>(null);
  if (!config) return <LoadFailed onRetry={onRetry} retrying={retrying} />;
  return (
    <>
      <ApiKeysForm config={config} />
      <SsoPanel config={config} onSaved={setSavedRedirect} />
      <SmtpPanel config={config} ssoRedirectBaseUrl={savedRedirect ?? String(config.ssoRedirectBaseUrl || '')} />
    </>
  );
}
