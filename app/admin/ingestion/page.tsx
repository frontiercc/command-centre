// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import IdentityConflictsCard from '@/components/admin/IdentityConflictsCard';
import CollectorConnection from '@/components/setup/CollectorConnection';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import { ToggleRow } from '@/components/admin/precision-admin';
import { PageBody, Panel, Muted, T, B, C, Tag, cx } from '@/components/precision/ui';
import { firstSeenLabel } from '@/lib/sources/first-seen';

interface OtelStatus {
  collectorTokenSet: boolean;
  collector?: { address: string; token: string | null };
  lastOtelEventAt: number | null;
  otelUserCount: number;
  newUsersToday: number;
  /** first_seen_in: the product of the person's earliest surviving prompt, else their arrival route. */
  recentOtelUsers: Array<{ id: string; display_name: string | null; email: string | null; department: string | null; last_seen_at: number | null; source: string | null; first_seen_in?: string }>;
  openai: {
    keySet: boolean;
    lastSyncAt: number | null;
    lastSync: { prompts: number; excluded: number; errors: number } | null;
    lastRecordAt: number | null;
    people: number;
    newToday: number;
    intervalMinutes: number;
    /** Pause sync is on (Access & Keys). */
    paused?: boolean;
    /** Show ChatGPT and Codex is on (Access & Keys). */
    shown?: boolean;
  };
}


export default function IngestionPage() {
  const { showToast } = useToast();

  const [otelStatus, setOtelStatus] = useState<OtelStatus | null>(null);
  const [otelLoading, setOtelLoading] = useState(true);
  const [configLoading, setConfigLoading] = useState(true);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [csvInput, setCsvInput] = useState('');
  const [prepopulating, setPrepopulating] = useState(false);
  const [prepopulateResult, setPrepopulateResult] = useState<{ created: number; skipped: number } | null>(null);
  const [excludedEmailsInput, setExcludedEmailsInput] = useState('');
  const [agentActions, setAgentActions] = useState(false);
  const [agentActionsSaving, setAgentActionsSaving] = useState(false);
  /** Anthropic's Activity Feed is being read: a record of sign-ins and admin actions, kept for everyone. */
  const [activityFeed, setActivityFeed] = useState(false);
  const [excludedEmailsSaving, setExcludedEmailsSaving] = useState(false);

  const fetchOtelStatus = () => {
    setOtelLoading(true);
    return getJson<OtelStatus>('/api/admin/otel-status')
      .then(d => {
        setOtelStatus(d);
      })
      .catch(() => {})
      .finally(() => setOtelLoading(false));
  };

  const loadConfig = () => getJson('/api/config')
    .then(d => {
      setAgentActions(String(d.agentActionsEnabled) === 'true');
      setActivityFeed(String(d.complianceActivitySyncEnabled) === 'true' && Boolean(d.complianceAccessKey));
      if (d.otelExcludedEmails) {
        try {
          const list: string[] = JSON.parse(String(d.otelExcludedEmails));
          setExcludedEmailsInput(list.join('\n'));
        } catch { /* ignore */ }
      }
      setConfigLoaded(true);
    })
    .catch(() => {});

  const retryConfig = () => {
    setRetrying(true);
    loadConfig().finally(() => setRetrying(false));
  };

  useEffect(() => {
    fetchOtelStatus();
    loadConfig().finally(() => setConfigLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gate initial render on BOTH the status fetch and the config fetch, so the
  // page never flashes default/empty values (unchecked toggles, "Not set…",
  // empty exclusions) while config is still in flight. A manual "Refresh" only
  // re-runs fetchOtelStatus, which toggles otelLoading alone — configLoading
  // is already false by then, so pageLoading tracks otelLoading alone.
  const pageLoading = otelLoading || configLoading;

  // Collector status helper
  const collectorStatus = (() => {
    if (!otelStatus) return null;
    const { collectorTokenSet, lastOtelEventAt } = otelStatus;
    if (!collectorTokenSet) return 'red';
    if (!lastOtelEventAt) return 'amber';
    const ageMs = Date.now() - lastOtelEventAt * 1000;
    return ageMs < 10 * 60 * 1000 ? 'green' : 'amber';
  })();

  // OpenAI Compliance API status: not connected is a choice, not a fault.
  const openaiStatus = (() => {
    const o = otelStatus?.openai;
    if (!o || !o.keySet) return { tone: 'off' as const, text: 'Not connected' };
    if (o.paused) return { tone: 'amber' as const, text: 'Sync paused: nothing new is collected until it is switched back on' };
    if (!o.lastSyncAt) return { tone: 'amber' as const, text: 'Key set, awaiting the first sync' };
    if (o.lastSync && o.lastSync.errors > 0) return { tone: 'red' as const, text: 'The last sync reported errors' };
    // A sync is late after three missed runs.
    const late = Date.now() - o.lastSyncAt * 1000 > (o.intervalMinutes * 3 + 10) * 60 * 1000;
    if (late) return { tone: 'amber' as const, text: 'No sync recently' };
    return { tone: 'green' as const, text: o.lastRecordAt ? 'Syncing, ChatGPT and Codex records arriving' : 'Syncing, no records yet' };
  })();

  const handlePrepopulate = async () => {
    const lines = csvInput.trim().split('\n').filter(Boolean);
    const users = lines.map(line => {
      const [email, display_name, department] = line.split(',').map(s => s.trim());
      return { email, display_name: display_name || undefined, department: department || undefined };
    }).filter(u => u.email);

    if (users.length === 0) {
      showToast('No valid rows found. Format: email,display_name,department', 'error');
      return;
    }

    setPrepopulating(true);
    setPrepopulateResult(null);
    try {
      const res = await fetch('/api/admin/otel-prepopulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ users }),
      });
      if (!res.ok) throw new Error('Request failed');
      const result = await res.json();
      setPrepopulateResult(result);
      showToast(`Created ${result.created}, skipped ${result.skipped}`, 'success');
      if (result.created > 0) fetchOtelStatus();
    } catch {
      showToast('Failed to pre-populate users', 'error');
    } finally {
      setPrepopulating(false);
    }
  };

  const handleSaveExcludedEmails = async () => {
    setExcludedEmailsSaving(true);
    const emails = excludedEmailsInput
      .split('\n')
      .map(e => e.trim().toLowerCase())
      .filter(Boolean);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ otelExcludedEmails: JSON.stringify(emails) }),
      });
      if (!res.ok) throw new Error('Request failed');
      showToast(`Saved: ${emails.length} email${emails.length === 1 ? '' : 's'} excluded`, 'success');
    } catch {
      showToast('Failed to save exclusion list', 'error');
    } finally {
      setExcludedEmailsSaving(false);
    }
  };

  const handleAgentActions = async (on: boolean) => {
    setAgentActionsSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agentActionsEnabled: String(on) }),
      });
      if (!res.ok) throw new Error('Request failed');
      setAgentActions(on);
      showToast(on ? 'Recording what AI agents do' : 'Stopped recording what AI agents do', 'success');
    } catch {
      showToast('The change was not saved. Try again.', 'error');
    } finally {
      setAgentActionsSaving(false);
    }
  };

  return (
    <>
      <TopBar title="Ingestion" subtitle="Claude through OpenTelemetry and Anthropic's APIs, ChatGPT and Codex through OpenAI's Compliance API" />
      <PageBody className="max-w-[1000px]">

        {pageLoading && <LoadingSpinner />}

        {!pageLoading && (
          <>
            {/* Connect Claude: address, bearer token and settings ready to copy */}
            <Panel title="Connect Claude" subtitle="Your collector's address and bearer token, and the settings ready to copy.">
              {otelStatus?.collector ? (
                <CollectorConnection
                  address={otelStatus.collector.address}
                  token={otelStatus.collector.token}
                  // Without the address in use, the panel says it could not load rather than showing the old one.
                  onAddressSaved={address => setOtelStatus(s => s && { ...s, collector: address && s.collector ? { ...s.collector, address } : undefined })}
                />
              ) : (
                <Muted>Could not load the collector details. Refresh the page to try again.</Muted>
              )}
            </Panel>

            {/* Claude collector status (OpenTelemetry only; ChatGPT and Codex have their own panel below) */}
            <Panel
              title="Claude collector (OpenTelemetry)"
              right={
                <button type="button" className={B.secondary} onClick={fetchOtelStatus}>
                  Refresh
                </button>
              }
            >
              <div className="flex items-start gap-3">
                <span
                  className="mt-1 h-2.5 w-2.5 rounded-full flex-shrink-0"
                  style={{ background: collectorStatus === 'green' ? C.good : collectorStatus === 'amber' ? C.medium : C.high }}
                />
                <div className="min-w-0">
                  <p className={cx('m-0 text-[14px] font-semibold',
                    collectorStatus === 'green' ? 'text-[#1A7F37]' :
                    collectorStatus === 'amber' ? 'text-[#B54708]' :
                    'text-[#B42318]')}>
                    {collectorStatus === 'green' ? 'Collector active, OTel events flowing' :
                     collectorStatus === 'amber' ? (otelStatus?.lastOtelEventAt ? 'Collector token set, no events in the last 10 minutes' : 'Awaiting first OTel event') :
                     'Collector token not configured'}
                  </p>
                  <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F] tabular-nums">
                    People seen through Claude telemetry: {otelStatus?.otelUserCount ?? 0} &middot; {otelStatus?.newUsersToday ?? 0} new today
                    {otelStatus?.lastOtelEventAt ? ` · Last event ${new Date(otelStatus.lastOtelEventAt * 1000).toLocaleString('en-GB')}` : ''}
                  </p>
                </div>
              </div>
            </Panel>

            {/* Connect ChatGPT and Codex: what OpenAI's Compliance API needs, where to enter it, then its status */}
            <Panel title="Connect ChatGPT and Codex" badge={<Tag tone="neutral" title="ChatGPT and Codex support is in preview">Preview</Tag>} subtitle="OpenAI's Compliance API, read with an admin key. Nothing is set on people's computers.">
              <p className="m-0 text-[13px] text-[#4D4D4D]">
                ChatGPT Chat and ChatGPT Work prompts join Work Pulse, Codex prompts join Developer Pulse, and their spend joins FinOps,
                a few hours behind. It needs ChatGPT Enterprise or Edu, and three things from OpenAI&apos;s admin console:
              </p>
              <ol className="mt-2 mb-0 pl-5 list-decimal text-[13px] text-[#4D4D4D] flex flex-col gap-1">
                <li><span className="font-medium text-[#0A0A0A]">An OpenAI Admin API key</span>, created by a ChatGPT workspace owner under Credentials → Admin keys, with read access to conversation messages, Codex logs, Codex turns and costs.</li>
                <li><span className="font-medium text-[#0A0A0A]">The ChatGPT workspace ID</span>, shown in the workspace settings.</li>
                <li><span className="font-medium text-[#0A0A0A]">The OpenAI organisation ID</span> (org-…), which ChatGPT spend needs. Codex spend needs only the workspace ID.</li>
              </ol>
              <div className="mt-3">
                <Link href="/admin/security" className={B.secondary}>Enter them in Access &amp; Keys</Link>
              </div>
              <div className="mt-4 pt-3 border-t border-[#F2F2F2]">
                <div className="flex items-start gap-3">
                  <span
                    className="mt-1 h-2.5 w-2.5 rounded-full flex-shrink-0"
                    style={{ background: openaiStatus.tone === 'green' ? C.good : openaiStatus.tone === 'amber' ? C.medium : openaiStatus.tone === 'red' ? C.high : C.input }}
                  />
                  <div className="min-w-0">
                    <p className={cx('m-0 text-[14px] font-semibold',
                      openaiStatus.tone === 'green' ? 'text-[#1A7F37]' :
                      openaiStatus.tone === 'amber' ? 'text-[#B54708]' :
                      openaiStatus.tone === 'red' ? 'text-[#B42318]' : 'text-[#333333]')}>
                      {openaiStatus.text}
                    </p>
                    {otelStatus?.openai.keySet ? (
                      <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F] tabular-nums">
                        {otelStatus.openai.people} {otelStatus.openai.people === 1 ? 'person' : 'people'} seen &middot; {otelStatus.openai.newToday} new today
                        {otelStatus.openai.lastSyncAt ? ` · Last sync ${new Date(otelStatus.openai.lastSyncAt * 1000).toLocaleString('en-GB')}` : ''}
                        {otelStatus.openai.lastSync ? ` · ${otelStatus.openai.lastSync.prompts} new prompt${otelStatus.openai.lastSync.prompts === 1 ? '' : 's'} in it` : ''}
                        {otelStatus.openai.lastSync && otelStatus.openai.lastSync.excluded > 0 ? `, ${otelStatus.openai.lastSync.excluded} excluded` : ''}
                        {otelStatus.openai.lastRecordAt ? ` · Latest record ${new Date(otelStatus.openai.lastRecordAt * 1000).toLocaleString('en-GB')}` : ''}
                      </p>
                    ) : null}
                    {otelStatus?.openai.keySet && otelStatus.openai.shown === false && (
                      <p className="m-0 mt-1 text-[13px] text-[#666666]">
                        Hidden from the analytics screens: Show ChatGPT and Codex is off on Access &amp; Keys. Collection carries on, and the Audit Log lists every prompt.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </Panel>

            <IdentityConflictsCard />

            {/* Recent users, from every capture path */}
            <Panel title="Recent users" subtitle="First seen through Claude's telemetry, Anthropic's Compliance API or OpenAI's Compliance API" flush>
              {(otelStatus?.recentOtelUsers ?? []).length === 0 ? (
                <div className="p-4"><Muted>No users yet.</Muted></div>
              ) : (
                <div className="overflow-x-auto">
                  <table className={T.table}>
                    <thead>
                      <tr className={T.headRow}>
                        <th className={T.th}>Name</th>
                        <th className={T.th}>Email</th>
                        <th className={T.th}>Department</th>
                        <th className={T.th}>First seen in</th>
                        <th className={T.th}>Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {otelStatus!.recentOtelUsers.map(u => (
                        <tr key={u.id} className={T.row}>
                          <td className={T.td}>{u.display_name || 'not set'}</td>
                          <td className={cx(T.tdMute, 'font-mono text-[13px]')}>{u.email || 'not set'}</td>
                          <td className={T.tdMute}>{u.department || 'No department'}</td>
                          <td className={cx(T.tdMute, 'whitespace-nowrap')}>{u.first_seen_in ?? firstSeenLabel(null, null, u.source)}</td>
                          <td className={cx(T.tdMute, 'tabular-nums whitespace-nowrap')}>
                            {u.last_seen_at ? new Date(u.last_seen_at * 1000).toLocaleString('en-GB') : 'never'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>

            {/* Pre-populate Users */}
            <Panel title="Pre-populate users">
              <div className="flex flex-col gap-3">
                <label htmlFor="otel-prepopulate" className="text-[13px] text-[#666666] leading-5">
                  Paste a CSV list of users (one per line: <code className="text-[12px] font-mono bg-[#F2F2F2] px-1 rounded-[6px]">email,display_name,department</code>).
                  Rows where the email already exists are skipped. Each new person gets a sign-in account they can&apos;t use until an
                  admin sets it up or they reset their password. Their role is their department&apos;s, if it has one, or Work Pulse.
                  Departments you load here count as confirmed. Each person is matched by email when they first appear in
                  Claude&apos;s telemetry or OpenAI&apos;s Compliance API, so their name and department are in place from the start.
                </label>
                <textarea
                  id="otel-prepopulate"
                  value={csvInput}
                  onChange={e => setCsvInput(e.target.value)}
                  rows={6}
                  placeholder={`alice@example.com,Alice Smith,Engineering\nbob@example.com,Bob Jones,Design`}
                  className={cx(B.input, 'w-full font-mono resize-y')}
                />
                <div className="flex items-center gap-3 flex-wrap">
                  <button
                    type="button"
                    onClick={handlePrepopulate}
                    disabled={prepopulating || !csvInput.trim()}
                    className={B.primary}
                  >
                    {prepopulating ? 'Importing...' : 'Import users'}
                  </button>
                  {prepopulateResult && (
                    <span className="text-[13px] text-[#666666] tabular-nums">
                      Created <strong className="text-[#0A0A0A]">{prepopulateResult.created}</strong>, skipped <strong className="text-[#0A0A0A]">{prepopulateResult.skipped}</strong>
                    </span>
                  )}
                </div>
              </div>
            </Panel>

            {!configLoaded ? <LoadFailed onRetry={retryConfig} retrying={retrying} /> : (
            <>
            <Panel title="Agent actions" subtitle="For the Audit Log's Agent actions tab" flush>
              <ToggleRow
                first
                label="Record what AI agents do"
                hint={<>Saves each command, file and web address that Claude Code, Claude Cowork and Codex act on, with the reason Claude gave and whether it ran, so you can look into an incident. Commands are kept as they were run, with the passwords, keys and personal data that are recognised hidden, so treat them like prompts. Command output, and what file tools and connectors handle, are not saved. Admins see everyone, managers their own department. Deleted when the prompts are. Only covers what happens after you turn it on. To see which machine a command ran on, also set <code className="font-mono text-[12px]">OTEL_RESOURCE_INCLUDE_HOST=1</code> for Claude Code.</>}
                checked={agentActions}
                onChange={handleAgentActions}
                disabled={agentActionsSaving}
              />
            </Panel>

            {/* Exclude OTel Users */}
            <Panel title="Exclude people from monitoring">
              <div className="flex flex-col gap-3">
                <label htmlFor="otel-excluded" className="text-[13px] text-[#666666] leading-5">
                  Claude records (telemetry, and what Anthropic&apos;s Compliance and Analytics APIs send) and ChatGPT and Codex records from
                  OpenAI&apos;s Compliance API for these email addresses are silently dropped from now on: no data written, no alerts fired.
                  GitHub commits by them are not counted as theirs or listed as unmatched.
                  Data already collected stays until you delete it on the person&apos;s User Insights page.
                  {activityFeed && ' The record of sign-ins and admin actions from Anthropic’s Activity Feed is still kept for everyone, these people included.'}
                  {' '}The match ignores capital letters.
                  Use this for executives, risk teams, or other roles that should not be monitored.
                  One email address per line.
                </label>
                <textarea
                  id="otel-excluded"
                  value={excludedEmailsInput}
                  onChange={e => setExcludedEmailsInput(e.target.value)}
                  rows={5}
                  placeholder={`ceo@example.com\ncto@example.com\nrisk.team@example.com`}
                  className={cx(B.input, 'w-full font-mono resize-y')}
                />
                <div>
                  <button
                    type="button"
                    onClick={handleSaveExcludedEmails}
                    disabled={excludedEmailsSaving}
                    className={B.primary}
                  >
                    {excludedEmailsSaving ? 'Saving…' : 'Save exclusion list'}
                  </button>
                </div>
              </div>
            </Panel>
            </>
            )}
          </>
        )}

      </PageBody>
    </>
  );
}
