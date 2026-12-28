// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the weekly digest form. Its settings are held by useDigestSettings.
import { Panel, Pill, Notice, B, cx } from '@/components/precision/ui';
import { ToggleRow, Field } from '@/components/admin/precision-admin';
import { LoadFailed } from '@/components/admin/load-settings';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import type { useDigestSettings } from './useDigestSettings';

export default function DigestPanel({ digest }: { digest: ReturnType<typeof useDigestSettings> }) {
  const {
    digestLoaded, digestRetrying, retryDigest, digestEnabled, setDigestEnabled, digestSendHourUtc,
    setDigestSendHourUtc, digestRecipients, setDigestRecipients, digestSlackWebhookUrl,
    setDigestSlackWebhookUrl, digestTeamsWebhookUrl, setDigestTeamsWebhookUrl, digestHubUrl, setDigestHubUrl,
    digestLastSentWeek, digestNextSendPreview, digestChannels, digestSaving, digestTesting, digestTestResult,
    handleSaveDigest, handleSendDigestTest,
  } = digest;

  if (!digestLoaded) return (
    <Panel title="Weekly digest">
      <LoadFailed onRetry={retryDigest} retrying={digestRetrying} />
    </Panel>
  );

  return (
    <Panel
      title="Weekly digest"
      flush
      right={
        <>
          <Pill tone={digestChannels.email ? 'good' : 'neutral'}>Email: {digestChannels.email ? 'configured' : 'not configured'}</Pill>
          <Pill tone={digestChannels.slack ? 'good' : 'neutral'}>Slack: {digestChannels.slack ? 'configured' : 'not configured'}</Pill>
          <Pill tone={digestChannels.teams ? 'good' : 'neutral'}>Teams: {digestChannels.teams ? 'configured' : 'not configured'}</Pill>
        </>
      }
    >
      <ToggleRow
        first
        label="Enable weekly digest"
        hint={<>Sends a Monday-morning summary of last week&apos;s AI activity (Developer Pulse + Work Pulse + top anomaly) by email, Slack or Microsoft Teams, whichever are set up below. Saved with the settings below.</>}
        ariaLabel="Enable weekly digest"
        checked={digestEnabled}
        onChange={setDigestEnabled}
      />

      <div className="p-4 border-t border-[#F2F2F2] grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field label="Send hour (UTC)" hint="Digest is only ever sent on Mondays, at or after this hour.">
          <select
            value={digestSendHourUtc}
            onChange={(e) => setDigestSendHourUtc(e.target.value)}
            className={cx(B.select, 'w-32')}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>
            ))}
          </select>
        </Field>

        <Field label="Hub URL" hint={<>Used to build the &quot;Open Command Centre&quot; link in the digest.</>}>
          <input
            type="text"
            value={digestHubUrl}
            onChange={(e) => setDigestHubUrl(e.target.value)}
            className={cx(B.input, 'w-full')}
            placeholder="https://command-centre.example.com"
          />
        </Field>

        <Field label="Recipients (email)" hint="Comma-separated. Needs Email (SMTP) set up on Admin → Access & Keys." className="md:col-span-2">
          <textarea
            value={digestRecipients}
            onChange={(e) => setDigestRecipients(e.target.value)}
            className={cx(B.input, 'w-full h-20 leading-5')}
            placeholder="exec@yourcompany.com, cio@yourcompany.com"
          />
        </Field>

        <div className="flex flex-col gap-1.5 md:col-span-2 min-w-0">
          <label htmlFor="digest-slack-webhook" className="text-[14px] font-medium text-[#0A0A0A]">Slack webhook URL</label>
          <div className="flex gap-2">
            <input
              id="digest-slack-webhook"
              type="password"
              autoComplete="new-password"
              value={digestSlackWebhookUrl}
              onChange={(e) => setDigestSlackWebhookUrl(e.target.value)}
              className={cx(B.input, 'flex-1 min-w-0 font-mono')}
              placeholder="https://hooks.slack.com/services/..."
            />
            <SecretRemoveButton
              configKey="digestSlackWebhookUrl"
              label="Digest Slack webhook"
              hasValue={digestSlackWebhookUrl.length > 0}
              onRemoved={() => setDigestSlackWebhookUrl('')}
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5 md:col-span-2 min-w-0">
          <label htmlFor="digest-teams-webhook" className="text-[14px] font-medium text-[#0A0A0A]">Microsoft Teams webhook URL</label>
          <div className="flex gap-2">
            <input
              id="digest-teams-webhook"
              type="password"
              autoComplete="new-password"
              value={digestTeamsWebhookUrl}
              onChange={(e) => setDigestTeamsWebhookUrl(e.target.value)}
              className={cx(B.input, 'flex-1 min-w-0 font-mono')}
              placeholder="https://....logic.azure.com/workflows/..."
            />
            <SecretRemoveButton
              configKey="digestTeamsWebhookUrl"
              label="Digest Microsoft Teams webhook"
              hasValue={digestTeamsWebhookUrl.length > 0}
              onRemoved={() => setDigestTeamsWebhookUrl('')}
            />
          </div>
          <span className="text-[13px] text-[#8F8F8F]">From the &quot;Send webhook alerts to a channel&quot; workflow in the Teams channel.</span>
        </div>
      </div>

      <div className="px-4 py-3 border-t border-[#F2F2F2] flex flex-wrap gap-x-6 gap-y-1 text-[13px] text-[#666666]">
        <span>Last sent: <span className="text-[#0A0A0A]">{digestLastSentWeek ? new Date(Number(digestLastSentWeek) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Never'}</span></span>
        <span>Status: <span className="text-[#0A0A0A]">{digestNextSendPreview || 'not available'}</span></span>
      </div>

      {digestTestResult && (
        <div className="px-4 pb-3">
          <Notice tone={digestTestResult.email === 'failed' || digestTestResult.slack === 'failed' || digestTestResult.teams === 'failed' ? 'error' : 'success'}>
            {digestTestResult.isSample && <p className="m-0 mb-1 font-semibold">Sample data: no completed week yet</p>}
            <p className="m-0 font-mono text-[13px]">Email: {digestTestResult.email} &nbsp;|&nbsp; Slack: {digestTestResult.slack}{digestTestResult.teams ? <> &nbsp;|&nbsp; Teams: {digestTestResult.teams}</> : null}</p>
            {digestTestResult.errors.length > 0 && (
              <p className="m-0 mt-1 font-mono text-[13px]">{digestTestResult.errors.join('; ')}</p>
            )}
          </Notice>
        </div>
      )}

      <div className="px-4 py-3 border-t border-[#F2F2F2] flex flex-wrap items-center gap-2">
        <button type="button" onClick={handleSaveDigest} disabled={digestSaving} className={B.primary}>
          {digestSaving ? 'Saving...' : 'Save settings'}
        </button>
        <a
          href="/api/admin/digest/preview"
          target="_blank"
          rel="noopener noreferrer"
          className={B.accent}
        >
          Preview digest
        </a>
        <button type="button" onClick={handleSendDigestTest} disabled={digestTesting} className={B.secondary}>
          {digestTesting ? 'Sending...' : 'Send test now'}
        </button>
      </div>
    </Panel>
  );
}
