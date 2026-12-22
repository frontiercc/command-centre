// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The weekly digest settings on the System page: loading, saving and sending a test.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { getJson } from '@/components/admin/load-settings';

interface DigestConfig {
  digestEnabled: boolean;
  digestSendHourUtc: number;
  digestRecipients: string;
  digestSlackWebhookUrl: string;
  digestTeamsWebhookUrl: string;
  digestHubUrl: string;
  digestLastSentWeek: string | null;
  nextSendPreview: string;
  channels: { email: boolean; slack: boolean; teams?: boolean };
}

interface DigestTestResult {
  email: 'sent' | 'skipped' | 'failed';
  slack: 'sent' | 'skipped' | 'failed';
  teams?: 'sent' | 'skipped' | 'failed';
  errors: string[];
  isSample: boolean;
}

export function useDigestSettings() {
  const [digestLoaded, setDigestLoaded] = useState(false);
  const [digestRetrying, setDigestRetrying] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [digestSendHourUtc, setDigestSendHourUtc] = useState('7');
  const [digestRecipients, setDigestRecipients] = useState('');
  const [digestSlackWebhookUrl, setDigestSlackWebhookUrl] = useState('');
  const [digestTeamsWebhookUrl, setDigestTeamsWebhookUrl] = useState('');
  const [digestHubUrl, setDigestHubUrl] = useState('');
  const [digestLastSentWeek, setDigestLastSentWeek] = useState<string | null>(null);
  const [digestNextSendPreview, setDigestNextSendPreview] = useState('');
  const [digestChannels, setDigestChannels] = useState<{ email: boolean; slack: boolean; teams?: boolean }>({ email: false, slack: false, teams: false });
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestTesting, setDigestTesting] = useState(false);
  const [digestTestResult, setDigestTestResult] = useState<DigestTestResult | null>(null);
  const { showToast } = useToast();

  const loadDigestConfig = () =>
    getJson<DigestConfig>('/api/admin/digest')
      .then(data => {
        setDigestEnabled(!!data.digestEnabled);
        setDigestSendHourUtc(String(data.digestSendHourUtc ?? 7));
        setDigestRecipients(data.digestRecipients || '');
        setDigestSlackWebhookUrl(data.digestSlackWebhookUrl || '');
        setDigestTeamsWebhookUrl(data.digestTeamsWebhookUrl || '');
        setDigestHubUrl(data.digestHubUrl || '');
        setDigestLastSentWeek(data.digestLastSentWeek);
        setDigestNextSendPreview(data.nextSendPreview || '');
        setDigestChannels(data.channels || { email: false, slack: false, teams: false });
        setDigestLoaded(true);
      })
      .catch(console.error);

  const retryDigest = () => {
    setDigestRetrying(true);
    loadDigestConfig().finally(() => setDigestRetrying(false));
  };

  const handleSaveDigest = async () => {
    setDigestSaving(true);
    try {
      const res = await fetch('/api/admin/digest', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          digestEnabled: String(digestEnabled),
          digestSendHourUtc,
          digestRecipients,
          digestSlackWebhookUrl,
          digestTeamsWebhookUrl,
          digestHubUrl,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        showToast('Weekly Digest settings saved', 'success');
        loadDigestConfig();
      } else {
        showToast(data.error || 'Failed to save digest settings', 'error');
      }
    } catch {
      showToast('Failed to save digest settings', 'error');
    } finally {
      setDigestSaving(false);
    }
  };

  const handleSendDigestTest = async () => {
    setDigestTesting(true);
    setDigestTestResult(null);
    try {
      const res = await fetch('/api/admin/digest/test', { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        setDigestTestResult(data);
        showToast('Test digest dispatched', 'success');
      } else {
        showToast(data.error || 'Failed to send test digest', 'error');
      }
    } catch {
      showToast('Failed to send test digest', 'error');
    } finally {
      setDigestTesting(false);
    }
  };

  return {
    loadDigestConfig, digestLoaded, digestRetrying, retryDigest, digestEnabled, setDigestEnabled,
    digestSendHourUtc, setDigestSendHourUtc, digestRecipients, setDigestRecipients, digestSlackWebhookUrl,
    setDigestSlackWebhookUrl, digestTeamsWebhookUrl, setDigestTeamsWebhookUrl, digestHubUrl, setDigestHubUrl,
    digestLastSentWeek, digestNextSendPreview, digestChannels, digestSaving, digestTesting, digestTestResult,
    handleSaveDigest, handleSendDigestTest,
  };
}
