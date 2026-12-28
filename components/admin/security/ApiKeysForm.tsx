// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The keys the hub uses: Claude, the Claude Enterprise APIs, OpenAI and the direct ingest secret.
// One form because one Save button covers all of it.
import { useRef, useState } from 'react';
import Link from 'next/link';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import { getJson } from '@/components/admin/load-settings';
import { ToggleRow } from '@/components/admin/precision-admin';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Tag, B, cx } from '@/components/precision/ui';
import { ApiKeyField, FormField, type LoadedConfig, type TestStatus } from './parts';

// The secret fields handleSave() below posts to POST /api/config. The
// `ignored[]` warning must only fire for a field that was actually stored,
// not for a key that was simply never configured (posted blank every save).
// Tracked via loadedSecretsRef, updated whenever /api/config is re-fetched.
const SECURITY_SAVE_SECRET_FIELDS = [
  'anthropicAiApiKey', 'bedrockApiKey', 'anthropicAdminApiKey', 'anthropicAnalyticsApiKey',
  'complianceAccessKey', 'otelEndpointSecret', 'openaiAdminApiKey',
] as const;

/** Which of those have a stored (non-empty, masked) value. */
function loadedSecrets(data: LoadedConfig): Set<string> {
  return new Set(SECURITY_SAVE_SECRET_FIELDS.filter(field => String(data[field] ?? '')));
}

export default function ApiKeysForm({ config }: { config: LoadedConfig }) {
  const [anthropicAiApiKey, setAnthropicAiApiKey] = useState(String(config.anthropicAiApiKey || ''));
  const [aiProvider, setAiProvider] = useState<'anthropic' | 'bedrock'>(String(config.aiProvider || '').toLowerCase() === 'bedrock' ? 'bedrock' : 'anthropic');
  const [bedrockRegion, setBedrockRegion] = useState(String(config.bedrockRegion || ''));
  const [bedrockApiKey, setBedrockApiKey] = useState(String(config.bedrockApiKey || ''));
  const [bedrockTestMessage, setBedrockTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [anthropicAdminApiKey, setAnthropicAdminApiKey] = useState(String(config.anthropicAdminApiKey || ''));
  const [anthropicAnalyticsApiKey, setAnthropicAnalyticsApiKey] = useState(String(config.anthropicAnalyticsApiKey || ''));
  const [complianceAccessKey, setComplianceAccessKey] = useState(String(config.complianceAccessKey || ''));
  const [complianceLastSyncAt, setComplianceLastSyncAt] = useState(String(config.complianceLastSyncAt || ''));
  const [complianceLastSyncStats, setComplianceLastSyncStats] = useState(String(config.complianceLastSyncStats || ''));
  const [otelEndpointSecret, setOtelEndpointSecret] = useState(String(config.otelEndpointSecret || ''));
  // --- OpenAI Compliance API (ChatGPT and Codex) ---
  const [openaiAdminApiKey, setOpenaiAdminApiKey] = useState(String(config.openaiAdminApiKey || ''));
  const [openaiWorkspaceId, setOpenaiWorkspaceId] = useState(String(config.openaiWorkspaceId || ''));
  const [openaiOrganizationId, setOpenaiOrganizationId] = useState(String(config.openaiOrganizationId || ''));
  const [openaiLastSyncAt, setOpenaiLastSyncAt] = useState(String(config.openaiLastSyncAt || ''));
  const [openaiLastSyncStats, setOpenaiLastSyncStats] = useState(String(config.openaiLastSyncStats || ''));
  // Pause the sync (key and data kept) and show or hide ChatGPT and Codex on the analytics screens.
  const [openaiSyncPaused, setOpenaiSyncPaused] = useState(String(config.openaiSyncPaused ?? 'false') === 'true');
  const [openaiShown, setOpenaiShown] = useState(String(config.openaiShown ?? 'true') !== 'false');
  // A saved key comes back masked; a typed, unsaved key is plain.
  const openaiKeySaved = openaiAdminApiKey.includes('••••••••');
  const [openaiTestStatus, setOpenaiTestStatus] = useState<TestStatus>('idle');
  const [openaiTestMessage, setOpenaiTestMessage] = useState('');
  const [openaiTestOk, setOpenaiTestOk] = useState(false);
  // Which of SECURITY_SAVE_SECRET_FIELDS currently have a stored (non-empty,
  // masked) value. See the note above that list.
  const loadedSecretsRef = useRef<Set<string>>(loadedSecrets(config));
  const [testStatuses, setTestStatuses] = useState<Record<string, TestStatus>>({});
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anthropicAiApiKey,
          aiProvider,
          bedrockRegion: bedrockRegion.trim(),
          bedrockApiKey,
          anthropicAdminApiKey,
          anthropicAnalyticsApiKey,
          complianceAccessKey,
          otelEndpointSecret,
          openaiAdminApiKey,
          openaiWorkspaceId,
          openaiOrganizationId,
          openaiSyncPaused: openaiSyncPaused ? 'true' : 'false',
          openaiShown: openaiShown ? 'true' : 'false',
        }),
      });
      if (res.ok) {
        showToast('Settings saved successfully', 'success');
        const result = await res.json();
        // Only warn about a field that was actually STORED before this save —
        // a secret that was never configured is posted blank on every save
        // (the field is legitimately empty) and must not false-alarm. See
        // the note above SECURITY_SAVE_SECRET_FIELDS.
        const ignoredSecrets = (result.ignored ?? []).filter(
          (i: { key: string; reason: string }) =>
            i.reason === 'blank-not-clearable' && loadedSecretsRef.current.has(i.key)
        );
        if (ignoredSecrets.length > 0) {
          window.alert(
            `Not changed: ${ignoredSecrets.map((i: { key: string }) => i.key).join(', ')}.\n` +
            'Blanking a stored key does not remove it. Use its Remove button.'
          );
        }
        // Re-fetch so sensitive fields show the server's MASKED representation
        // instead of the raw value the user just typed (display only — the
        // real key is already saved; the POST route ignores masked values).
        try {
          const cfg = await getJson('/api/config');
          setAnthropicAiApiKey(String(cfg.anthropicAiApiKey || ''));
          setBedrockApiKey(String(cfg.bedrockApiKey || ''));
          setAnthropicAdminApiKey(String(cfg.anthropicAdminApiKey || ''));
          setAnthropicAnalyticsApiKey(String(cfg.anthropicAnalyticsApiKey || ''));
          setComplianceAccessKey(String(cfg.complianceAccessKey || ''));
          setOtelEndpointSecret(String(cfg.otelEndpointSecret || ''));
          setOpenaiAdminApiKey(String(cfg.openaiAdminApiKey || ''));
          loadedSecretsRef.current = loadedSecrets(cfg);
        } catch { /* refresh is cosmetic; the save itself succeeded */ }
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save settings', 'error');
      }
    } catch {
      showToast('Failed to save settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async (key: string, value: string) => {
    setTestStatuses(prev => ({ ...prev, [key]: 'testing' }));
    try {
      const isUnchangedMask = value.includes('••••••••');
      const res = await fetch('/api/config/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value: isUnchangedMask ? undefined : value, ...(key === 'bedrockApiKey' ? { region: bedrockRegion } : {}) }),
      });
      const result = await res.json();
      setTestStatuses(prev => ({ ...prev, [key]: result.ok ? 'success' : 'error' }));
      if (key === 'bedrockApiKey') setBedrockTestMessage({ ok: Boolean(result.ok), text: String((result.ok ? result.note : result.error) || '') });
    } catch {
      setTestStatuses(prev => ({ ...prev, [key]: 'error' }));
    }
    setTimeout(() => setTestStatuses(prev => ({ ...prev, [key]: 'idle' })), 5000);
  };

  // OpenAI's test also needs the workspace ID, and says why a key failed
  // (which log type it cannot read), so it has its own handler.
  const testOpenAi = async () => {
    setOpenaiTestStatus('testing');
    setOpenaiTestMessage('');
    try {
      const isUnchangedMask = openaiAdminApiKey.includes('••••••••');
      const res = await fetch('/api/config/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'openaiAdminApiKey', value: isUnchangedMask ? undefined : openaiAdminApiKey, workspaceId: openaiWorkspaceId, organizationId: openaiOrganizationId }),
      });
      const result = await res.json();
      setOpenaiTestStatus(result.ok ? 'success' : 'error');
      setOpenaiTestOk(Boolean(result.ok));
      setOpenaiTestMessage(result.ok
        ? `The key can read ChatGPT conversations, Codex logs and Codex turns${result.note ? `. ${result.note}` : ', and costs.'}`
        : String(result.error || 'The test failed.'));
    } catch {
      setOpenaiTestStatus('error');
      setOpenaiTestOk(false);
      setOpenaiTestMessage('Could not reach the server.');
    }
    setTimeout(() => setOpenaiTestStatus('idle'), 5000);
  };

  return (
    <>
      {/* AI Features */}
      <Panel title="AI features">
        <div className="flex flex-col gap-5">
          <FormField label="Connect to Claude through">
            <select
              value={aiProvider}
              onChange={e => { setAiProvider(e.target.value === 'bedrock' ? 'bedrock' : 'anthropic'); setBedrockTestMessage(null); }}
              className={cx(B.select, 'w-full text-[14px]')}
            >
              <option value="anthropic">Anthropic API</option>
              <option value="bedrock">Amazon Bedrock</option>
            </select>
          </FormField>
          {aiProvider === 'anthropic' ? (
            <ApiKeyField
              label="Claude API Key"
              value={anthropicAiApiKey}
              onChange={setAnthropicAiApiKey}
              testStatus={testStatuses.anthropicAiApiKey ?? 'idle'}
              onTest={() => testConnection('anthropicAiApiKey', anthropicAiApiKey)}
              hint="A Claude API key created in the Claude Console (platform.claude.com) inside a workspace: a key that is not in a workspace is refused. Everything Claude writes or judges in Command Centre uses it."
              configKey="anthropicAiApiKey"
              onRemoved={() => { setAnthropicAiApiKey(''); loadedSecretsRef.current.delete('anthropicAiApiKey'); }}
            />
          ) : (
            <>
              <FormField label="AWS region">
                <input
                  type="text"
                  value={bedrockRegion}
                  onChange={e => setBedrockRegion(e.target.value)}
                  className={cx(B.input, 'w-full font-mono')}
                />
              </FormField>
              <div className="flex flex-col gap-1.5">
                <ApiKeyField
                  label="Bedrock API key"
                  value={bedrockApiKey}
                  onChange={setBedrockApiKey}
                  testStatus={testStatuses.bedrockApiKey ?? 'idle'}
                  onTest={() => testConnection('bedrockApiKey', bedrockApiKey)}
                  placeholder=""
                  hint=""
                  configKey="bedrockApiKey"
                  onRemoved={() => { setBedrockApiKey(''); loadedSecretsRef.current.delete('bedrockApiKey'); }}
                />
                {bedrockTestMessage && (
                  <p className={cx('m-0 text-[13px]', bedrockTestMessage.ok ? 'text-[#1A7F37]' : 'text-[#B42318]')}>{bedrockTestMessage.text}</p>
                )}
              </div>
            </>
          )}
        </div>
      </Panel>

      {/* Claude Enterprise APIs */}
      <Panel title="Claude Enterprise APIs">
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <ApiKeyField
              label="Compliance Access Key"
              value={complianceAccessKey}
              onChange={setComplianceAccessKey}
              testStatus={testStatuses.complianceAccessKey ?? 'idle'}
              onTest={() => testConnection('complianceAccessKey', complianceAccessKey)}
              hint="Compliance Access Key (sk-ant-api01), created in claude.ai under Organization settings → API. Enterprise plan only. Needs the scopes read:compliance_user_data and read:compliance_activities. Reads Claude Chat, Claude Cowork and Claude Code sessions, and the organisation activity feed."
              configKey="complianceAccessKey"
              resetsNote="chat, session and activity cursors, last-sync status"
              onRemoved={() => {
                setComplianceAccessKey('');
                setTestStatuses(s => ({ ...s, complianceAccessKey: 'idle' }));
                // Removal deletes complianceLastSyncAt/complianceLastSyncStats
                // server-side (lib/config-secrets.ts associatedKeys) — clear the
                // stale "Last sync: ..." line here too instead of leaving it until reload.
                setComplianceLastSyncAt('');
                setComplianceLastSyncStats('');
                loadedSecretsRef.current.delete('complianceAccessKey');
              }}
            />
            {complianceLastSyncAt && (
              <p className="m-0 text-[13px] text-[#666666] tabular-nums">
                Last sync: {new Date(parseInt(complianceLastSyncAt, 10) * 1000).toLocaleString()}
                {(() => { try { const s = JSON.parse(complianceLastSyncStats || '{}'); return ` (${s.chatsProcessed ?? 0} chats, ${s.prompts ?? 0} prompts, ${s.connectors ?? 0} connectors, ${s.activities ?? 0} activities${(s.sessionsRead ?? 0) > 0 ? `; ${s.sessionsRead} Cowork and Claude Code sessions: ${s.sessionPrompts ?? 0} prompts added, ${s.sessionPromptsFilled ?? 0} filled in, ${s.sessionReplies ?? 0} replies` : ''}${(s.excluded ?? 0) > 0 ? `, ${s.excluded} excluded` : ''}${(s.errors?.length ?? 0) > 0 ? `, ${s.errors.length} error(s)` : ''})`; } catch { return ''; } })()}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2 pt-5 border-t border-[#F2F2F2]">
            <ApiKeyField
              label="Admin API Key (on the roadmap)"
              value={anthropicAdminApiKey}
              onChange={setAnthropicAdminApiKey}
              testStatus={testStatuses.anthropicAdminApiKey ?? 'idle'}
              onTest={() => testConnection('anthropicAdminApiKey', anthropicAdminApiKey)}
              hint="Admin API key (sk-ant-admin01) from a Claude Console organisation, created at platform.claude.com/settings/admin-keys. Used for Anthropic's cost figures when no Analytics API key is set. On Claude Enterprise use the Analytics API key instead."
              configKey="anthropicAdminApiKey"
              onRemoved={() => { setAnthropicAdminApiKey(''); loadedSecretsRef.current.delete('anthropicAdminApiKey'); }}
            />
          </div>
          <div className="flex flex-col gap-2 pt-5 border-t border-[#F2F2F2]">
            <ApiKeyField
              label="Analytics API Key"
              value={anthropicAnalyticsApiKey}
              onChange={setAnthropicAnalyticsApiKey}
              testStatus={testStatuses.anthropicAnalyticsApiKey ?? 'idle'}
              onTest={() => testConnection('anthropicAnalyticsApiKey', anthropicAnalyticsApiKey)}
              hint="Analytics API key, created by the Primary Owner in claude.ai at claude.ai/analytics/api-keys. Enterprise plan only. With read:analytics it feeds per-user adoption snapshots, Anthropic's cost for the FinOps drift check, and the seat count FinOps uses when no licensed seats figure is set. Add read:spend_limits to show each person's spend limit on Spend Review."
              configKey="anthropicAnalyticsApiKey"
              resetsNote="last ingested date, seat count (next key re-backfills)"
              onRemoved={() => { setAnthropicAnalyticsApiKey(''); loadedSecretsRef.current.delete('anthropicAnalyticsApiKey'); }}
            />
            <div className="flex items-center gap-3 flex-wrap">
              <button
                type="button"
                onClick={() => testConnection('anthropicAnalyticsApiKeySpendLimits', anthropicAnalyticsApiKey)}
                disabled={!anthropicAnalyticsApiKey || testStatuses.anthropicAnalyticsApiKeySpendLimits === 'testing'}
                className={cx(B.link, 'disabled:text-[#B3B3B3] disabled:no-underline')}
              >
                {testStatuses.anthropicAnalyticsApiKeySpendLimits === 'testing' ? 'Checking spend limits access…' : 'Check spend limits access'}
              </button>
              {testStatuses.anthropicAnalyticsApiKeySpendLimits === 'success' && <span className="text-[13px] text-[#1A7F37]">The key can read spend limits.</span>}
              {testStatuses.anthropicAnalyticsApiKeySpendLimits === 'error' && <span className="text-[13px] text-[#B42318]">The key can&apos;t read spend limits. It needs read:spend_limits, a Claude Enterprise plan and usage credits turned on.</span>}
            </div>
          </div>
        </div>
      </Panel>

      {/* OpenAI Compliance API: ChatGPT and Codex */}
      <Panel title="OpenAI (ChatGPT and Codex)" badge={<Tag tone="neutral" title="ChatGPT and Codex support is in preview">Preview</Tag>}>
        <div className="flex flex-col gap-4">
          <ApiKeyField
            label="OpenAI Admin API Key"
            value={openaiAdminApiKey}
            onChange={setOpenaiAdminApiKey}
            testStatus={openaiTestStatus}
            onTest={testOpenAi}
            placeholder="OpenAI admin key"
            hint="Created by a ChatGPT workspace owner at admin.openai.com under Credentials → Admin keys. ChatGPT Enterprise or Edu only. Give it read access to conversation messages, Codex logs, Codex turns and costs. Brings ChatGPT prompts into Work Pulse, Codex prompts into Developer Pulse, and their spend into FinOps."
            configKey="openaiAdminApiKey"
            resetsNote="sync position, last-sync status"
            onRemoved={() => {
              setOpenaiAdminApiKey('');
              setOpenaiTestStatus('idle');
              setOpenaiTestMessage('');
              setOpenaiLastSyncAt('');
              setOpenaiLastSyncStats('');
              loadedSecretsRef.current.delete('openaiAdminApiKey');
            }}
          />
          {openaiTestMessage && (
            <p className={cx('m-0 text-[13px]', openaiTestOk ? 'text-[#1A7F37]' : 'text-[#B42318]')}>{openaiTestMessage}</p>
          )}
          <FormField label="ChatGPT workspace ID">
            <input
              type="text"
              value={openaiWorkspaceId}
              onChange={e => setOpenaiWorkspaceId(e.target.value)}
              className={cx(B.input, 'w-full font-mono')}
              placeholder="Shown in admin.openai.com under your workspace settings"
            />
          </FormField>
          <FormField label="OpenAI organisation ID">
            <input
              type="text"
              value={openaiOrganizationId}
              onChange={e => setOpenaiOrganizationId(e.target.value)}
              className={cx(B.input, 'w-full font-mono')}
              placeholder="org-…, needed for ChatGPT spend"
            />
          </FormField>
          <div className="-mx-4 border-y border-[#F2F2F2]">
            {/* Pause sync only once a key is saved: before then there is no sync to pause. */}
            {openaiKeySaved && (
            <ToggleRow
              first
              label="Pause sync"
              hint={<>Stops collecting ChatGPT and Codex activity without removing the key. Everything already collected stays on screen, and switching it back on carries on from where it stopped, missing nothing that OpenAI still keeps. Removing the key stops the sync for good.</>}
              checked={openaiSyncPaused}
              onChange={setOpenaiSyncPaused}
            />
            )}
            <ToggleRow
              first={!openaiKeySaved}
              label="Show ChatGPT and Codex"
              hint={<>Shows ChatGPT and Codex on the dashboard, Work Pulse, Developer Pulse, FinOps, Spend Review, the S&amp;C Board, use cases, reports and briefings. Off makes those screens show Claude only; collection carries on, so switching it back on shows everything with no gap. The Audit Log always lists ChatGPT and Codex prompts.</>}
              checked={openaiShown}
              onChange={setOpenaiShown}
            />
          </div>
          {openaiSyncPaused && openaiKeySaved && (
            <p className="m-0 text-[13px] text-[#666666]">Sync paused. Nothing new is collected until it is switched back on and saved.</p>
          )}
          {openaiLastSyncAt && (
            <p className="m-0 text-[13px] text-[#666666] tabular-nums">
              {openaiSyncPaused ? 'Last sync before pausing: ' : 'Last sync: '}{new Date(parseInt(openaiLastSyncAt, 10) * 1000).toLocaleString('en-GB')}
              {(() => {
                try {
                  const s = JSON.parse(openaiLastSyncStats || '{}');
                  const p = s.prompts ?? {};
                  return ` (${s.files ?? 0} files, ${p.chatgpt_chat ?? 0} ChatGPT Chat, ${p.chatgpt_work ?? 0} ChatGPT Work and ${p.codex ?? 0} Codex prompts${(s.errors?.length ?? 0) > 0 ? `, ${s.errors.length} error(s)` : ''})`;
                } catch { return ''; }
              })()}
            </p>
          )}
        </div>
      </Panel>

      {/* Endpoint Security */}
      <Panel title="Endpoint security">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="otel-endpoint-secret" className="text-[14px] font-medium text-[#0A0A0A]">
            Direct ingest secret (advanced)
          </label>
          <div className="flex gap-2">
            <input
              id="otel-endpoint-secret"
              type="text"
              value={otelEndpointSecret}
              onChange={e => setOtelEndpointSecret(e.target.value)}
              className={cx(B.input, 'flex-1 min-w-0')}
              placeholder="Leave empty when Claude sends telemetry through the collector"
            />
            <SecretRemoveButton
              configKey="otelEndpointSecret"
              label="Direct ingest secret"
              hasValue={otelEndpointSecret.length > 0}
              onRemoved={() => { setOtelEndpointSecret(''); loadedSecretsRef.current.delete('otelEndpointSecret'); }}
            />
          </div>
          <span className="text-[13px] text-[#8F8F8F] leading-5">
            Leave this empty when Claude sends telemetry through the collector, as in the Docker install: the collector checks the bearer token itself. Set it only if clients send telemetry straight to the hub, with this as their bearer token.
          </span>
        </div>
      </Panel>

      {/* Save button (API keys and endpoint secret) */}
      <div className="flex items-center gap-4 flex-wrap">
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className={B.primary}
        >
          {saving ? 'Saving...' : 'Save settings'}
        </button>
        <Link
          href="/admin/access-audit"
          className="text-[13px] font-medium text-[#1F6F8B] hover:underline"
        >
          View the access audit log &rarr;
        </Link>
      </div>
    </>
  );
}
