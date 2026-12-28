// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Access & Keys. Loads what the panels need, then each panel (components/admin/security) looks after
// its own fields and saving.
import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import { useToast } from '@/components/shared/ToastProvider';
import { PageBody, Muted } from '@/components/precision/ui';
import { sharedGet } from '@/components/shared/shared-get';
import { sortLabels } from '@/lib/ui/alphabetical';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import SessionsPanel from '@/components/admin/security/SessionsPanel';
import SettingsForms from '@/components/admin/security/SettingsForms';
import TwoFactorPanel from '@/components/admin/security/TwoFactorPanel';
import UsersPanel from '@/components/admin/security/UsersPanel';
import type { ActiveSession, AdminUser, AgentRow, LoadedConfig } from '@/components/admin/security/parts';

export default function SecurityPage() {
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<LoadedConfig | null>(null);
  const [retrying, setRetrying] = useState(false);
  // null until they have loaded: an empty table would read as nobody being there.
  const [adminUsers, setAdminUsers] = useState<AdminUser[] | null>(null);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<string[]>([]);
  const [activeSessions, setActiveSessions] = useState<ActiveSession[] | null>(null);
  const [mfaEnabled, setMfaEnabled] = useState(false);

  const { showToast } = useToast();

  const loadSettings = () => getJson<LoadedConfig>('/api/config')
    .then(setConfig)
    .catch(() => showToast('Failed to load configuration', 'error'));

  const loadUsers = () => getJson<{ users: AdminUser[]; agents: AgentRow[] }>('/api/admin/users')
    .then(data => {
      setAgents(data.agents || []);
      setAdminUsers(data.users || []);
    })
    .catch(() => showToast('Failed to load the sign-in accounts', 'error'));

  const loadSessions = () => getJson<{ sessions: ActiveSession[] }>('/api/admin/sessions')
    .then(data => setActiveSessions(data.sessions || []))
    .catch(() => {});

  const retry = (load: () => Promise<unknown>) => () => {
    setRetrying(true);
    load().finally(() => setRetrying(false));
  };

  useEffect(() => {
    const loadSession = sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(data => {
        setCurrentUserId(data?.user?.id ?? null);
        setMfaEnabled(data?.user?.totpEnabled ?? false);
      })
      .catch(() => {});

    const loadDepartments = fetch('/api/users')
      .then(r => r.json())
      .then((rows: Array<{ department?: string | null }>) => {
        const depts = sortLabels([...new Set(rows.map(u => u.department).filter((d): d is string => Boolean(d)))]);
        setDepartments(depts);
      })
      .catch(() => {});

    // Each panel takes its starting values once, so all of these finish (or fail) before any is shown.
    Promise.all([loadSettings(), loadUsers(), loadSession, loadDepartments, loadSessions()])
      .finally(() => setLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) {
    return (
      <>
        <TopBar title="Access & Keys" subtitle="API keys and endpoint configuration" />
        <PageBody>
          <Muted>Loading...</Muted>
        </PageBody>
      </>
    );
  }

  return (
    <>
      <TopBar title="Access & Keys" subtitle="API keys and endpoint configuration" />
      <PageBody wide>
        {adminUsers
          ? <UsersPanel initialUsers={adminUsers} agents={agents} currentUserId={currentUserId} departments={departments} />
          : <LoadFailed title="The sign-in accounts could not be loaded." onRetry={retry(loadUsers)} retrying={retrying} />}
        {activeSessions
          ? <SessionsPanel initialSessions={activeSessions} />
          : <LoadFailed title="The active sessions could not be loaded." onRetry={retry(loadSessions)} retrying={retrying} />}
        <TwoFactorPanel initialEnabled={mfaEnabled} />
        <SettingsForms config={config} retrying={retrying} onRetry={retry(loadSettings)} />
      </PageBody>
    </>
  );
}
