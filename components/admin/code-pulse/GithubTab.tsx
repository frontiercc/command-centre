// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, GitHub overlay tab: the token, the tracked repositories and commit authors.
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Pill, B, cx } from '@/components/precision/ui';
import { LoadFailed } from '@/components/admin/load-settings';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import GithubIdentityPanel from '@/components/pulse/admin/GithubIdentityPanel';
import { PanelActions, inlineCode } from './parts';
import type { useGithubOverlay } from './useGithubOverlay';

export default function GithubTab({ github, retryLoad, retrying }: {
  github: ReturnType<typeof useGithubOverlay>;
  retryLoad: (loads: Array<() => Promise<void>>) => void; retrying: boolean;
}) {
  const {
    data, repoList, setRepoList, token, setToken, saving, syncing, load, handleSave, handleSync,
  } = github;
  const { showToast } = useToast();

  return (
    <div className="flex flex-col gap-4">
      {!data && <LoadFailed onRetry={() => retryLoad([load])} retrying={retrying} />}

      {data && <Panel title="GitHub access" flush>
        <div className="px-4 py-3 flex flex-col gap-3">
          <p className="m-0 text-[13px] text-[#666666] leading-5">
            Command Centre stores daily commit and pull request counts per repo, daily commit counts per person (see
            Commit author mapping below), and for each closed pull request its number, when it was opened, closed and
            merged, whether Claude Code or Codex helped, and its author&apos;s department. It reads commit messages and
            pull request descriptions to tell whether an AI tool helped, and never stores them, any code or a commit SHA. Alert thresholds live on the Risk Scoring page.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="password"
              autoComplete="new-password"
              value={token}
              onChange={e => setToken(e.target.value)}
              placeholder={data?.tokenConfigured ? 'Token configured. Paste to replace' : 'github_pat_…'}
              aria-label="GitHub API token"
              className={cx(B.input, 'flex-1 min-w-[220px]')}
            />
            <Pill tone={data?.tokenConfigured ? 'good' : 'neutral'}>
              {data?.tokenConfigured ? 'Token set' : 'No token'}
            </Pill>
            <SecretRemoveButton
              configKey="githubToken"
              label="GitHub API token"
              hasValue={!!data?.tokenConfigured}
              resetsNote="last GitHub sync time"
              onRemoved={() => { setToken(''); load(); }}
            />
          </div>
          <p className="m-0 text-[13px] text-[#8F8F8F] leading-5">
            Optional for public repos (60 requests/hour unauthenticated). For private repos, a read-only
            fine-grained PAT with both Contents: read (commit counts) and Pull requests: read (merged-PR
            counts). Missing the latter doesn&apos;t error, it just silently reports 0 PRs merged forever.
            Leave blank to keep the current token.
          </p>
        </div>
      </Panel>}

      {data && <Panel title="Tracked repositories" flush>
        <div className="px-4 py-3 flex flex-col gap-3">
          <p className="m-0 text-[13px] text-[#666666] leading-5">
            The GitHub repositories to pull shipping volume for, as <code className={inlineCode}>owner/repo</code>.
            Add as many as your team ships to. Command Centre syncs daily commit and PR counts per repo, and attributes
            commits to people by author email/mapping, never commit contents or SHAs.
          </p>
          <div className="flex flex-col gap-2">
            {repoList.map((repo, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  type="text"
                  value={repo}
                  onChange={e => setRepoList(prev => prev.map((r, j) => (j === i ? e.target.value : r)))}
                  placeholder="owner/repo"
                  aria-label="Repository"
                  className={cx(B.input, 'flex-1 font-mono text-[13px]')}
                />
                <button
                  type="button"
                  onClick={() => setRepoList(prev => (prev.length === 1 ? [''] : prev.filter((_, j) => j !== i)))}
                  className="text-[16px] leading-none px-2 text-[#8F8F8F] hover:text-[#B42318] shrink-0"
                  aria-label="Remove repository"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <div>
            <button type="button" onClick={() => setRepoList(prev => [...prev, ''])} className={B.link}>
              + Add repository
            </button>
          </div>
        </div>
        <PanelActions>
          <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button
            type="button"
            onClick={handleSync}
            disabled={syncing || (data?.mappings?.length ?? 0) === 0}
            className={B.secondary}
          >
            {syncing ? 'Syncing…' : 'Sync now'}
          </button>
          <span className="text-[13px] text-[#8F8F8F]">
            {data?.lastSync ? `Last sync: ${new Date(data.lastSync).toLocaleString()}` : 'Never synced'} · automatic every 12 hours
          </span>
        </PanelActions>
      </Panel>}

      <GithubIdentityPanel onToast={showToast} synced={!!data?.lastSync} />
    </div>
  );
}
