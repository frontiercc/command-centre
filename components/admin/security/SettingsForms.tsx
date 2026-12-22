// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The forms that save stored settings. Shown only once those settings have loaded: a form filled
// with blanks would save the blanks, switching single sign-on off.
import { Notice, B } from '@/components/precision/ui';
import ApiKeysForm from './ApiKeysForm';
import SmtpPanel from './SmtpPanel';
import SsoPanel from './SsoPanel';
import type { LoadedConfig } from './parts';

export default function SettingsForms({ config, retrying, onRetry }: {
  config: LoadedConfig | null; retrying: boolean; onRetry: () => void;
}) {
  if (!config) {
    return (
      <div role="alert">
        <Notice
          tone="error"
          title="Your settings could not be loaded."
          action={<button type="button" onClick={onRetry} disabled={retrying} className={B.secondary}>{retrying ? 'Loading...' : 'Try again'}</button>}
        >
          Nothing has been changed.
        </Notice>
      </div>
    );
  }
  return (
    <>
      <ApiKeysForm config={config} />
      <SsoPanel config={config} />
      <SmtpPanel config={config} />
    </>
  );
}
