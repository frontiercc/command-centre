// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The GitHub overlay settings of the Developer Pulse admin page: loading, saving and syncing.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { getJson } from '@/components/admin/load-settings';

export interface GithubData {
  reposSeen: string[];
  mappings: Array<{ repo: string; github_repo: string }>;
  tokenConfigured: boolean;
  lastSync: string | null;
}

export function useGithubOverlay() {
  const [data, setData] = useState<GithubData | null>(null);
  const [repoList, setRepoList] = useState<string[]>([]);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { showToast } = useToast();

  const load = () =>
    getJson<GithubData>('/api/pulse/code/github')
      .then(d => {
        setData(d);
        // Manual multi-repo list: the owner/repo entries the admin tracks.
        const repos = [...new Set(d.mappings.map(m => m.github_repo).filter(Boolean))];
        setRepoList(repos.length > 0 ? repos : ['']);
      })
      .catch(() => {});

  const handleSave = async () => {
    setSaving(true);
    try {
      // Each tracked owner/repo is stored as its own mapping (repo === github_repo).
      const mappings = [...new Set(repoList.map(r => r.trim()).filter(Boolean))]
        .map(r => ({ repo: r, github_repo: r }));
      const body: Record<string, unknown> = { mappings };
      if (token.trim()) body.token = token.trim();
      const res = await fetch('/api/pulse/code/github', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      showToast('GitHub overlay settings saved', 'success');
      setToken('');
      load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await fetch('/api/pulse/code/github', { method: 'POST' });
      const result = await res.json();
      if (!res.ok) throw new Error(result.error || 'Sync failed');
      showToast(`Sync complete: ${result.synced} repo(s) synced, ${result.failed} failed`, result.failed > 0 ? 'error' : 'success');
      load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Sync failed', 'error');
    } finally {
      setSyncing(false);
    }
  };

  return {
    data, repoList, setRepoList, token, setToken, saving, syncing, load, handleSave, handleSync,
  };
}
