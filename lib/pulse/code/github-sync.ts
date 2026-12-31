// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * GitHub overlay sync — repo shipping volume + per-user attribution.
 *
 * Repo level: daily commit and merged-PR counts per repo
 * (github_repo_stats). Per-user level (REVISED DECISION):
 * each commit's author (already present in the same API response) is resolved
 * via the admin identity map, then a case-insensitive users.email match, into
 * per-user DAILY COUNTS (github_user_repo_stats). Unresolved authors land in
 * github_unmatched_authors — an admin-only queue, wiped and rewritten every
 * sync, capped at UNMATCHED_CAP rows. What is NEVER stored: commit SHAs,
 * messages, per-commit rows, or GitHub display names. Commit messages and
 * pull request descriptions are read in memory only, to spot Claude Code's
 * attribution (lib/pulse/code/github-pr-assist.ts). The full sync window is
 * rewritten every run, so adding a mapping re-attributes the whole window on
 * the next sync.
 *
 * Pull requests (migration 0068): one row per pull request closed in the
 * window, with its opened / closed / merged times and whether Claude or Codex
 * helped; no title, description, author or commit.
 *
 * Tool split (migration 0047): each commit is matched in memory to a commit
 * the same person recorded through Claude Code or Codex at about the same
 * time (lib/pulse/code/github-tool-match.ts), and only the per-day counts are
 * stored beside commit_count: made with Claude Code, made with Codex, no AI
 * tool recorded.
 *
 * Works unauthenticated for public repos (60 req/h); set `github_token`
 * (read-only fine-grained PAT) for private repos and normal rate limits.
 * Tests MOCK `fetch` — never hit the network.
 */
import { readPersonDepartments } from '@/lib/pulse/department-members';
import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { bestRecordFirst } from '@/lib/db/user-by-email';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { identityCandidates, bestUnmatchedIdentity, excludedAuthorTest, type CommitAuthor } from '@/lib/pulse/code/github-identity';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';
import { matchCommitsToTools, loadToolCommitTimes, emptyToolCounts, addTool, type CommitTool, type ToolCounts } from '@/lib/pulse/code/github-tool-match';
import { prAssistance, type PrAssist } from '@/lib/pulse/code/github-pr-assist';

const SYNC_WINDOW_DAYS = 35;   // covers the 30-day UI windows with margin
const MAX_PAGES = 5;           // 500 commits per repo per sync — log if truncated
const UNMATCHED_CAP = 50;
/** Pull requests per repo per sync whose commits are read, with a token only (one call each); longest unread first. */
const PR_COMMIT_LOOKUPS = 100;
const MAX_PR_PAGES = 10;       // 1,000 closed pull requests per repo per sync — log if truncated

export interface RepoMapping {
  repo: string;
  github_repo: string;
}

export function isValidGithubRepo(value: string): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(value);
}

/** Bucket ISO timestamps into UTC YYYY-MM-DD counts. Exported for tests. */
export function bucketByUtcDate(timestamps: string[]): Map<string, number> {
  const buckets = new Map<string, number>();
  for (const ts of timestamps) {
    const d = new Date(ts);
    if (isNaN(d.getTime())) continue;
    const key = d.toISOString().slice(0, 10);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  return buckets;
}

async function githubGet(path: string, token: string): Promise<{ ok: boolean; status: number; json: unknown; linkNext: boolean }> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ccc-code-pulse',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const linkNext = (res.headers.get('link') ?? '').includes('rel="next"');
  let json: unknown = null;
  try { json = await res.json(); } catch { /* non-JSON error body */ }
  return { ok: res.ok, status: res.status, json, linkNext };
}

/** Only these fields are read from GitHub's commit list: never the message or SHA. */
interface CommitDatum { date: string; authorDate: string | null; email: string | null; login: string | null }

async function fetchCommitData(githubRepo: string, sinceIso: string, token: string, errors: string[]): Promise<CommitDatum[] | null> {
  const out: CommitDatum[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await githubGet(
      `/repos/${githubRepo}/commits?since=${encodeURIComponent(sinceIso)}&per_page=100&page=${page}`,
      token,
    );
    if (!r.ok) {
      console.error(`[GithubSync] ${githubRepo} commits fetch failed: HTTP ${r.status}`);
      errors.push(`${githubRepo} commits: HTTP ${r.status}`);
      return null;
    }
    const items = Array.isArray(r.json)
      ? r.json as Array<{ commit?: { committer?: { date?: string }; author?: { email?: string; date?: string } }; author?: { login?: string } | null }>
      : [];
    for (const c of items) {
      if (c.commit?.committer?.date) {
        out.push({
          date: c.commit.committer.date,
          authorDate: c.commit.author?.date ?? null,
          email: c.commit.author?.email ?? null,
          login: c.author?.login ?? null,
        });
      }
    }
    if (items.length < 100 || !r.linkNext) return out;
  }
  console.log(`[GithubSync] ${githubRepo}: commit list truncated at ${MAX_PAGES * 100}; counts for the window are a floor, not exact`);
  return out;
}

/** A pull request closed in the window. Its description is read in memory only. */
interface ClosedPr { number: number; createdAt: number; closedAt: number; mergedAt: number | null; mergedIso: string | null; body: string | null; authorLogin: string | null }

async function fetchClosedPrs(githubRepo: string, sinceIso: string, token: string, errors: string[]): Promise<ClosedPr[] | null> {
  const since = new Date(sinceIso).getTime();
  const secs = (iso: string | null | undefined) => {
    const t = iso ? new Date(iso).getTime() : NaN;
    return isNaN(t) ? null : Math.floor(t / 1000);
  };
  const out = new Map<number, ClosedPr>(); // by number: a pull request updated while paging appears twice
  for (let page = 1; page <= MAX_PR_PAGES; page++) {
    const r = await githubGet(
      `/repos/${githubRepo}/pulls?state=closed&sort=updated&direction=desc&per_page=100${page > 1 ? `&page=${page}` : ''}`,
      token,
    );
    if (!r.ok) {
      console.error(`[GithubSync] ${githubRepo} PR fetch failed: HTTP ${r.status}`);
      errors.push(`${githubRepo} pull requests: HTTP ${r.status}`);
      return null;
    }
    const items = Array.isArray(r.json)
      ? r.json as Array<{ number?: number; created_at?: string; closed_at?: string | null; updated_at?: string | null; merged_at: string | null; body?: string | null; user?: { login?: string } | null }>
      : [];
    for (const p of items) {
      const closedAt = secs(p.closed_at);
      const createdAt = secs(p.created_at);
      if (typeof p.number !== 'number' || closedAt === null || createdAt === null || closedAt * 1000 < since) continue;
      out.set(p.number, { number: p.number, createdAt, closedAt, mergedAt: secs(p.merged_at), mergedIso: p.merged_at ?? null, body: p.body ?? null, authorLogin: p.user?.login ?? null });
    }
    // Newest update first, and closing one updates it: once a page reaches back past the window, so has the list.
    const oldest = secs(items[items.length - 1]?.updated_at);
    if (items.length < 100 || !r.linkNext || (oldest !== null && oldest * 1000 < since)) return [...out.values()];
  }
  console.log(`[GithubSync] ${githubRepo}: pull request list truncated at ${MAX_PR_PAGES * 100}; figures for the window are a floor, not exact`);
  return [...out.values()];
}

/** A pull request's commits: SHA and message (read in memory only), author and author time. */
async function fetchPrCommits(githubRepo: string, prNumber: number, token: string): Promise<{ status: number; commits: Array<{ sha: string | null; message: string; email: string | null; login: string | null; authorDate: string | null }> | null }> {
  const r = await githubGet(`/repos/${githubRepo}/pulls/${prNumber}/commits?per_page=100`, token);
  if (!r.ok) return { status: r.status, commits: null };
  const items = Array.isArray(r.json)
    ? r.json as Array<{ sha?: string; commit?: { message?: string; author?: { email?: string; date?: string } }; author?: { login?: string } | null }>
    : [];
  return { status: r.status, commits: items.map(c => ({ sha: c.sha ?? null, message: c.commit?.message ?? '', email: c.commit?.author?.email ?? null, login: c.author?.login ?? null, authorDate: c.commit?.author?.date ?? null })) };
}

export async function getMappings(): Promise<RepoMapping[]> {
  const client = await getTypedClient();
  const t = schema.githubRepoMap;
  return client
    .select({ repo: t.repo, github_repo: t.github_repo })
    .from(t)
    .orderBy(t.repo);
}

/** Bots can never be mapped to a person: skip queueing them in the
 * unmatched-author queue (their commits still count in github_repo_stats —
 * repo-level totals are untouched). Matches on the FINAL identity string
 * (login:<name> preferred by bestUnmatchedIdentity, else the raw email) so
 * both a bot's real login account and its noreply-only commits are caught. */
function isBotIdentity(identity: string): boolean {
  const lower = identity.toLowerCase();
  return (lower.startsWith('login:') && lower.endsWith('[bot]')) ||
    lower.includes('[bot]@users.noreply.github.com');
}

/**
 * `errors` lists every GitHub call that failed ("owner/repo commits: HTTP 401").
 * The scheduler records a non-empty list as a job failure —
 * a rejected token used to log and still count as a successful run.
 */
export async function runGithubSync(): Promise<{ synced: number; failed: number; errors: string[] }> {
  const mappings = await getMappings();
  if (mappings.length === 0) {
    // Untracked-everything instance: don't leave a stale queue forever.
    const client = await getTypedClient();
    await client.delete(schema.githubUnmatchedAuthors);
    return { synced: 0, failed: 0, errors: [] };
  }

  const token = await getConfigValue('githubToken');
  const client = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const sinceIso = new Date(Date.now() - SYNC_WINDOW_DAYS * 24 * 3600 * 1000).toISOString();
  const sinceDateStr = sinceIso.slice(0, 10);
  const t = schema.githubRepoStats;

  const gim = schema.githubIdentityMap;
  const gua = schema.githubUnmatchedAuthors;
  const gurs = schema.githubUserRepoStats;
  const usr = schema.users;

  const identityRows = await client.select({ identity: gim.identity, user_id: gim.user_id }).from(gim);
  const identityToUser = new Map(identityRows.map(r => [r.identity, r.user_id]));
  const userRows = await client.select({ id: usr.id, email: usr.email }).from(usr).where(isNotNull(usr.email)).orderBy(bestRecordFirst());
  const emailToUser = new Map<string, string>();
  for (const r of userRows) {
    const email = String(r.email).toLowerCase();
    if (!emailToUser.has(email)) emailToUser.set(email, r.id);
  }

  // Set once the commits are read: an excluded person's commits are counted, but never as theirs.
  let isExcluded: (a: CommitAuthor) => boolean = () => false;
  const resolveAuthor = (a: CommitAuthor): string | null => {
    if (isExcluded(a)) return null;
    for (const candidate of identityCandidates(a)) {
      const mapped = identityToUser.get(candidate);
      if (mapped) return mapped;
    }
    const email = a.email?.trim().toLowerCase();
    return (email && emailToUser.get(email)) || null;
  };

  const unmatchedCounts = new Map<string, number>();

  let synced = 0;
  let failed = 0;
  const errors: string[] = [];
  // 1. Fetch every repo first (commits, then merged PRs, repo by repo), so
  // each person's commits across all tracked repos can be matched together:
  // a tool commit records no repo.
  const fetched: Array<{ m: RepoMapping; commits: CommitDatum[]; prs: ClosedPr[] | null }> = [];
  // A network failure on one repo (fetch throws, unlike an HTTP error, which
  // returns null) marks that repo failed and the rest are still written, as
  // when each repo was written straight after its own fetch.
  for (const m of mappings) {
    try {
      const commitData = await fetchCommitData(m.github_repo, sinceIso, token, errors);
      if (commitData === null) { failed++; continue; }
      // null: GitHub refused the list, so the pull requests already stored are left as they are.
      const prs = await fetchClosedPrs(m.github_repo, sinceIso, token, errors);
      fetched.push({ m, commits: commitData, prs });
    } catch (err) {
      failed++;
      errors.push(`${m.github_repo}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const emailOf = new Map(userRows.map(r => [r.id, r.email]));
  isExcluded = excludedAuthorTest(
    await loadExcludedEmails(),
    fetched.flatMap(f => f.commits.map(c => ({ email: c.email, login: c.login }))),
    identityRows.map(r => [r.identity, emailOf.get(r.user_id) ?? null] as const),
  );

  // 2. Resolve each commit's author, then match each person's commits to the
  // commits Claude Code and Codex recorded for them (in memory, counts only).
  // The author time is used for matching (a rebase or merge changes the
  // committer time, not the time the person made the commit).
  interface Resolved { userId: string | null; at: number | null }
  const resolvedByRepo = fetched.map(f => f.commits.map((c): Resolved => {
    const t = new Date(c.authorDate ?? c.date).getTime();
    return { userId: resolveAuthor({ email: c.email, login: c.login }), at: isNaN(t) ? null : Math.floor(t / 1000) };
  }));
  const toolByRepo: CommitTool[][] = fetched.map(f => f.commits.map(() => null));
  const perUserCommits = new Map<string, Array<{ repoIdx: number; commitIdx: number; at: number }>>();
  resolvedByRepo.forEach((list, repoIdx) => list.forEach((r, commitIdx) => {
    if (!r.userId || r.at === null) return;
    if (!perUserCommits.has(r.userId)) perUserCommits.set(r.userId, []);
    perUserCommits.get(r.userId)!.push({ repoIdx, commitIdx, at: r.at });
  }));
  if (perUserCommits.size > 0) {
    let minAt = Infinity, maxAt = -Infinity;
    for (const list of perUserCommits.values()) for (const c of list) { minAt = Math.min(minAt, c.at); maxAt = Math.max(maxAt, c.at); }
    const toolTimes = await loadToolCommitTimes(client, minAt, maxAt);
    for (const [userId, list] of perUserCommits) {
      const times = toolTimes.get(userId);
      if (!times) continue;
      const tags = matchCommitsToTools(list.map(c => c.at), times);
      list.forEach((c, i) => { toolByRepo[c.repoIdx][c.commitIdx] = tags[i]; });
    }
  }

  // 2b. Who helped with each pull request: Claude Code's attribution in its
  // description or commit messages (read here, never stored), or a commit that
  // matches one Claude Code or Codex recorded. A pull request's commits are
  // read only with a token, at most PR_COMMIT_LOOKUPS per repo, longest unread
  // first; one not read this run keeps what an earlier run found.
  const gps = schema.githubPrStats;
  interface StoredPr { assisted: string | null; department: string | null; readAt: number | null }
  interface PrCommits { messages: string[]; commits: Array<{ key: string; userId: string | null; at: number | null }> }
  const storedByRepo: Array<Map<number, StoredPr>> = [];
  const prCommitsByRepo: Array<Map<number, PrCommits>> = fetched.map(() => new Map());
  for (let repoIdx = 0; repoIdx < fetched.length; repoIdx++) {
    const { m, prs } = fetched[repoIdx];
    const storedRows = await client
      .select({ n: gps.pr_number, assisted: gps.assisted, department: gps.department, readAt: gps.commits_read_at })
      .from(gps).where(eq(gps.repo, m.repo));
    const stored = new Map(storedRows.map(r => [r.n, { assisted: r.assisted, department: r.department, readAt: r.readAt === null ? null : Number(r.readAt) }]));
    storedByRepo.push(stored);
    if (!prs || !token) continue;
    // Marked ones too: a recorded commit that is theirs must not be left over to credit another pull request.
    const toRead = [...prs]
      .sort((a, b) => (stored.get(a.number)?.readAt ?? 0) - (stored.get(b.number)?.readAt ?? 0) || b.closedAt - a.closedAt)
      .slice(0, PR_COMMIT_LOOKUPS);
    let refused = 0, lastStatus = '';
    for (const pr of toRead) {
      try {
        const { status, commits: list } = await fetchPrCommits(m.github_repo, pr.number, token);
        if (!list) {
          refused++;
          lastStatus = `HTTP ${status}`;
          if (status === 403 || status === 429) break; // out of requests: the rest would be refused too
          continue;
        }
        prCommitsByRepo[repoIdx].set(pr.number, {
          messages: list.map(c => c.message),
          commits: list.map((c, i) => {
            const t = c.authorDate ? new Date(c.authorDate).getTime() : NaN;
            return { key: c.sha ?? `${m.github_repo}#${pr.number}#${i}`, userId: resolveAuthor({ email: c.email, login: c.login }), at: isNaN(t) ? null : Math.floor(t / 1000) };
          }),
        });
      } catch (err) {
        refused++;
        lastStatus = err instanceof Error ? err.message : String(err);
      }
    }
    if (refused) errors.push(`${m.github_repo} pull request commits: ${lastStatus}`);
  }
  // The author's department, for the split by team: their GitHub login through the identity map,
  // else the author of the pull request's first commit. Only the department is stored.
  const deptOf = await readPersonDepartments(client);

  // A person's pull request commits are matched to their tool commits all together, each commit once
  // however many pull requests carry it, so one recorded commit credits one GitHub commit.
  const prCommitsByUser = new Map<string, Map<string, number>>();
  for (const v of prCommitsByRepo.flatMap(mp => [...mp.values()])) {
    for (const c of v.commits) {
      if (!c.userId || c.at === null) continue;
      if (!prCommitsByUser.has(c.userId)) prCommitsByUser.set(c.userId, new Map());
      prCommitsByUser.get(c.userId)!.set(c.key, c.at);
    }
  }
  const toolOfCommit = new Map<string, CommitTool>();
  if (prCommitsByUser.size > 0) {
    let minAt = Infinity, maxAt = -Infinity;
    for (const list of prCommitsByUser.values()) for (const at of list.values()) { minAt = Math.min(minAt, at); maxAt = Math.max(maxAt, at); }
    const toolTimes = await loadToolCommitTimes(client, minAt, maxAt);
    for (const [userId, list] of prCommitsByUser) {
      const times = toolTimes.get(userId);
      if (!times) continue;
      const tags = matchCommitsToTools([...list.values()], times);
      [...list.keys()].forEach((key, i) => toolOfCommit.set(key, tags[i]));
    }
  }
  /** Who helped, whose team and when its commits were read, for one pull request. */
  const describePr = (repoIdx: number, pr: ClosedPr): { assisted: PrAssist | string; department: string | null; commits_read_at: number | null } => {
    const read = prCommitsByRepo[repoIdx].get(pr.number);
    const before = storedByRepo[repoIdx].get(pr.number);
    const author: CommitAuthor = { email: null, login: pr.authorLogin };
    const opener = pr.authorLogin ? resolveAuthor(author) : null;
    // An excluded person's pull request has no department: never that of a colleague who added to it.
    const excluded = isExcluded(author);
    const userId = excluded ? null : opener ?? read?.commits[0]?.userId ?? null;
    const found = prAssistance({ body: pr.body, commitMessages: read?.messages ?? [], commitTools: (read?.commits ?? []).map(c => toolOfCommit.get(c.key) ?? null) });
    return {
      // Not read this time: what its commits showed before stands, and Claude in any of them comes first.
      assisted: read ? found : before?.assisted === 'claude' ? 'claude' : found ?? before?.assisted ?? null,
      department: userId ? deptOf.get(userId) ?? null : read || excluded ? null : before?.department ?? null,
      commits_read_at: read ? now : before?.readAt ?? null,
    };
  };

  // 3. Write each repo's window.
  for (let repoIdx = 0; repoIdx < fetched.length; repoIdx++) {
    const { m, commits: commitData, prs: closedPrs } = fetched[repoIdx];
    const commitDates = commitData.map(c => c.date);

    const commits = bucketByUtcDate(commitDates);
    // With no list from GitHub, the merged counts already stored stay.
    const prs = closedPrs
      ? bucketByUtcDate(closedPrs.filter(p => p.mergedIso).map(p => p.mergedIso!))
      : new Map((await client.select({ date: t.date, n: t.prs_merged }).from(t).where(and(eq(t.repo, m.repo), gte(t.date, sinceDateStr)))).filter(r => Number(r.n) > 0).map(r => [r.date, Number(r.n)]));
    const allDates = new Set([...commits.keys(), ...prs.keys()]);

    // Per-day and per-person-per-day tool split, bucketed on the same
    // (committer) day as commit_count so the three always add up to it.
    const repoSplit = new Map<string, ToolCounts>();
    const perUserDay = new Map<string, number>(); // `${userId}\u0000${date}` -> count (NUL escape - cannot occur in a user_id)
    const perUserDaySplit = new Map<string, ToolCounts>();
    commitData.forEach((c, commitIdx) => {
      const day = new Date(c.date);
      if (isNaN(day.getTime())) return;
      const dateKey = day.toISOString().slice(0, 10);
      const tool = toolByRepo[repoIdx][commitIdx];
      if (!repoSplit.has(dateKey)) repoSplit.set(dateKey, emptyToolCounts());
      addTool(repoSplit.get(dateKey)!, tool);
      // Per-user attribution: map → email → unmatched.
      const userId = resolvedByRepo[repoIdx][commitIdx].userId;
      if (userId) {
        const key = `${userId}\u0000${dateKey}`;
        perUserDay.set(key, (perUserDay.get(key) ?? 0) + 1);
        if (!perUserDaySplit.has(key)) perUserDaySplit.set(key, emptyToolCounts());
        addTool(perUserDaySplit.get(key)!, tool);
      } else {
        const author = { email: c.email, login: c.login };
        const identity = isExcluded(author) ? null : bestUnmatchedIdentity(author);
        // Bots can never be mapped to a person -- never queue them. Also skip
        // anything longer than the identity route's 200-char cap, so the
        // queue can never display an identity the mapping POST would 400 on.
        if (identity && !isBotIdentity(identity) && identity.length <= 200) {
          unmatchedCounts.set(identity, (unmatchedCounts.get(identity) ?? 0) + 1);
        }
      }
    });

    // Full-window refresh: clear then rewrite so force-pushed/removed history
    // doesn't leave stale counts behind
    await client.delete(t).where(and(eq(t.repo, m.repo), gte(t.date, sinceDateStr)));
    for (const date of allDates) {
      const split = repoSplit.get(date) ?? emptyToolCounts();
      await client
        .insert(t)
        .values({
          repo: m.repo,
          date,
          commit_count: commits.get(date) ?? 0,
          prs_merged: prs.get(date) ?? 0,
          synced_at: now,
          claude_commit_count: split.claude,
          codex_commit_count: split.codex,
          no_tool_commit_count: split.none,
        })
        .onConflictDoUpdate({
          target: [t.repo, t.date],
          set: {
            commit_count: sql`excluded.commit_count`,
            prs_merged: sql`excluded.prs_merged`,
            synced_at: sql`excluded.synced_at`,
            claude_commit_count: sql`excluded.claude_commit_count`,
            codex_commit_count: sql`excluded.codex_commit_count`,
            no_tool_commit_count: sql`excluded.no_tool_commit_count`,
          },
        });
    }

    // The repo's rows are replaced outright, so a pull request closed before the window is not kept.
    if (closedPrs) {
      await client.delete(gps).where(eq(gps.repo, m.repo));
      for (const pr of closedPrs) {
        const values = {
          repo: m.repo, pr_number: pr.number, created_at: pr.createdAt, closed_at: pr.closedAt,
          merged_at: pr.mergedAt, ...describePr(repoIdx, pr), synced_at: now,
        };
        await client.insert(gps).values(values).onConflictDoUpdate({ target: [gps.repo, gps.pr_number], set: values });
      }
    }

    await client.delete(gurs).where(and(eq(gurs.repo, m.repo), gte(gurs.date, sinceDateStr)));
    for (const [key, count] of perUserDay) {
      const [userId, dateKey] = key.split('\u0000');
      const split = perUserDaySplit.get(key) ?? emptyToolCounts();
      await client
        .insert(gurs)
        .values({
          user_id: userId, repo: m.repo, date: dateKey, commit_count: count, synced_at: now,
          claude_commit_count: split.claude, codex_commit_count: split.codex, no_tool_commit_count: split.none,
        })
        .onConflictDoUpdate({
          target: [gurs.user_id, gurs.repo, gurs.date],
          set: {
            commit_count: sql`excluded.commit_count`, synced_at: sql`excluded.synced_at`,
            claude_commit_count: sql`excluded.claude_commit_count`,
            codex_commit_count: sql`excluded.codex_commit_count`,
            no_tool_commit_count: sql`excluded.no_tool_commit_count`,
          },
        });
    }

    synced++;
  }

  // Unmatched-author queue: wiped and rewritten every sync (never accumulates),
  // capped — the admin GitHub tab is its only surface. Gated on synced > 0:
  // a total-failure sync (every repo failed, e.g. an expired PAT) must leave
  // the existing queue intact rather than wiping it to empty; a PARTIAL
  // failure (some repos synced) still rewrites, since the queue then
  // reflects what was actually measured this run.
  if (synced > 0) {
    await client.delete(gua);
    const topUnmatched = [...unmatchedCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, UNMATCHED_CAP);
    for (const [identity, count] of topUnmatched) {
      await client.insert(gua).values({ identity, commit_count: count, last_synced: now });
    }
  }

  await setConfigValue('githubSyncLastRun', new Date().toISOString());
  console.log(`[GithubSync] ${synced} repo(s) synced, ${failed} failed`);
  return { synced, failed, errors };
}
