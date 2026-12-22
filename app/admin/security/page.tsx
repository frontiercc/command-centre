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
import { getJson } from '@/components/admin/load-settings';
import SessionsPanel from '@/components/admin/security/SessionsPanel';
import SettingsForms from '@/components/admin/security/SettingsForms';
import TwoFactorPanel from '@/components/admin/security/TwoFactorPanel';
import UsersPanel from '@/components/admin/security/UsersPanel';
import type { ActiveSession, AdminUser, AgentRow, LoadedConfig } from '@/components/admin/security/parts';

export default function SecurityPage() {
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<LoadedConfig | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>([]);
  const [agents, setAgents] = useState<AgentRow[]>([]);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [departments, setDepartments] = useState<string[]>([]);
  const [activeSessions, setActiveSessions] = useState<ActiveSession[]>([]);
  const [mfaEnabled, setMfaEnabled] = useState(false);

  const { showToast } = useToast();

  const loadSettings = () => getJson<LoadedConfig>('/api/config')
    .then(setConfig)
    .catch(() => showToast('Failed to load configuration', 'error'));

  const retrySettings = () => {
    setRetrying(true);
    loadSettings().finally(() => setRetrying(false));
  };

  useEffect(() => {

    const loadUsers = fetch('/api/admin/users')
      .then(r => r.json())
      .then((data: { users: AdminUser[]; agents: AgentRow[] }) => {
        setAdminUsers(data.users || []);
        setAgents(data.agents || []);
      })
      .catch(() => showToast('Failed to load admin users', 'error'));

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

    const loadSessions = fetch('/api/admin/sessions')
      .then(r => r.json())
      .then((data: { sessions: ActiveSession[] }) => setActiveSessions(data.sessions || []))
      .catch(() => {});

    // Each panel takes its starting values once, so all of these finish (or fail) before any is shown.
    Promise.all([loadSettings(), loadUsers, loadSession, loadDepartments, loadSessions])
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
        <UsersPanel initialUsers={adminUsers} agents={agents} currentUserId={currentUserId} departments={departments} />
        <SessionsPanel initialSessions={activeSessions} />
        <TwoFactorPanel initialEnabled={mfaEnabled} />
        <SettingsForms config={config} retrying={retrying} onRetry={retrySettings} />
      </PageBody>
    </>
  );
}
