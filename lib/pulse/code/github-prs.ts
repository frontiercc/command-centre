// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Pull requests Claude helped write, for the tracked repositories (lib/pulse/code/github-pr-assist.ts). */
import { gte } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { summarisePrs, type PrAssistSummary } from '@/lib/pulse/code/github-pr-assist';
import { openaiShown } from '@/lib/sources/openai-visibility';

export const PR_WINDOW_DAYS = 30;

/**
 * The organisation's pull requests, or one department's. Null when no repository is tracked or none
 * has a pull request closed in the window: the last 30 calendar days (UTC), as the shipping figures
 * beside it. While ChatGPT and Codex are hidden, Codex's count as no AI recorded, as its commits do.
 */
export async function getPrAssistSummary(nowS = Math.floor(Date.now() / 1000), department?: string): Promise<PrAssistSummary | null> {
  const client = await getTypedClient();
  const mapped = new Map((await client.select({ repo: schema.githubRepoMap.repo, github: schema.githubRepoMap.github_repo }).from(schema.githubRepoMap)).map(r => [r.repo, r.github.toLowerCase()]));
  if (mapped.size === 0) return null;
  const t = schema.githubPrStats;
  const rows = await client
    .select({ repo: t.repo, number: t.pr_number, created_at: t.created_at, closed_at: t.closed_at, merged_at: t.merged_at, assisted: t.assisted, department: t.department })
    .from(t)
    .where(gte(t.closed_at, (Math.floor(nowS / 86_400) - (PR_WINDOW_DAYS - 1)) * 86_400));
  // Two tracked names can point at the same GitHub repository (a clone and a worktree): each pull request once.
  const distinct = new Map(rows.filter(r => mapped.has(r.repo)).map(r => [`${mapped.get(r.repo)}#${r.number}`, r]));
  const shown = await openaiShown();
  const list = [...distinct.values()]
    .filter(r => !department || r.department === department)
    .map(r => (r.assisted === 'codex' && !shown ? { ...r, assisted: null } : r));
  if (list.length === 0) return null;
  return summarisePrs(list.map(r => ({ ...r, created_at: Number(r.created_at), closed_at: Number(r.closed_at), merged_at: r.merged_at === null ? null : Number(r.merged_at) })), PR_WINDOW_DAYS);
}
