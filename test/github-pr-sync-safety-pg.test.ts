// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What must never go wrong with the pull request figures (lib/pulse/code/github-sync.ts): a refused
// call wiping what is stored, busy repositories cut short, credit lost or given twice, and one pull
// request counted twice. On Postgres, with GitHub mocked.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { TestSql } from './helpers/sql';

const NOW = Date.now();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const S = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const CLAUDE = 'Co-Authored-By: Claude <noreply@anthropic.com>';

interface Pr { number: number; closed: string; body?: string | null; login?: string }
const pr = (p: Pr) => ({ number: p.number, created_at: p.closed, closed_at: p.closed, updated_at: p.closed, merged_at: p.closed, body: p.body ?? null, user: { login: p.login ?? 'nobody' } });
const commit = (sha: string, email: string, date: string, message = 'work') => ({ sha, commit: { message, author: { email, date } }, author: null });

/** GitHub as the sync sees it: pull requests in pages of 100, their commits, and calls to refuse. */
function github(state: { prs?: ReturnType<typeof pr>[]; commits?: Record<number, unknown[]>; refuse?: (url: string) => number | null }) {
  const urls: string[] = [];
  global.fetch = (async (input: unknown) => {
    const url = String(input);
    urls.push(url);
    const status = state.refuse?.(url) ?? null;
    if (status) return { ok: false, status, headers: { get: () => null }, json: async () => ({ message: 'no' }) };
    const one = /\/pulls\/(\d+)\/commits/.exec(url);
    if (one) return { ok: true, status: 200, headers: { get: () => null }, json: async () => state.commits?.[Number(one[1])] ?? [] };
    if (url.includes('/pulls?')) {
      const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? 1), all = state.prs ?? [];
      return { ok: true, status: 200, headers: { get: () => (all.length > page * 100 ? '<x>; rel="next"' : null) }, json: async () => all.slice((page - 1) * 100, page * 100) };
    }
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => [] };
  }) as unknown as typeof fetch;
  return urls;
}

describe('pull request sync', () => {
  const original = global.fetch;
  let sql: TestSql, cleanup: () => Promise<void>;
  let sync: typeof import('@/lib/pulse/code/github-sync').runGithubSync;
  let summary: typeof import('@/lib/pulse/code/github-prs').getPrAssistSummary;
  let setConfigValue: typeof import('@/lib/config').setConfigValue;
  beforeAll(async () => {
    const t = await (await import('./helpers/db')).createTestDatabase();
    sql = t.sql; cleanup = t.cleanup;
    ({ runGithubSync: sync } = await import('@/lib/pulse/code/github-sync'));
    ({ getPrAssistSummary: summary } = await import('@/lib/pulse/code/github-prs'));
    ({ setConfigValue } = await import('@/lib/config'));
    await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-ada', 'ada@example.com', 'Platform'), ('u-ben', 'ben@example.com', 'Data')`);
  }, 180_000);
  afterAll(async () => { global.fetch = original; if (cleanup) await cleanup(); });
  beforeEach(async () => {
    await sql.exec(`DELETE FROM github_pr_stats; DELETE FROM github_repo_stats; DELETE FROM github_repo_map; DELETE FROM codex_actions; DELETE FROM github_identity_map`);
    await sql.run(`INSERT INTO github_repo_map (repo, github_repo, created_at) VALUES ('a', 'org/a', 0)`);
    await setConfigValue('githubToken', 'ghp_test');
    await setConfigValue('openaiShown', 'true');
  });

  it('keeps the stored figures when GitHub refuses the pull request list', async () => {
    github({ prs: [1, 2, 3].map(number => pr({ number, closed: ago(number) })) });
    await sync();
    const merged = async () => Number((await sql.get<{ n: number }>(`SELECT SUM(prs_merged) AS n FROM github_repo_stats`))!.n);
    expect([(await summary())!.merged, await merged()]).toEqual([3, 3]);
    github({ refuse: url => (url.includes('/pulls?') ? 403 : null) });
    expect((await sync()).errors).toEqual(['org/a pull requests: HTTP 403']);
    expect([(await summary())!.merged, await merged()]).toEqual([3, 3]);
  });

  it('reads every pull request in the window, however many, and stops once past it', async () => {
    const prs = Array.from({ length: 180 }, (_, i) => pr({ number: 1000 - i, closed: ago(1 + i), body: i >= 100 ? CLAUDE : null }));
    const old = Array.from({ length: 250 }, (_, i) => pr({ number: 500 - i, closed: ago(24 * 60 + i) }));
    const urls = github({ prs: [...prs, ...old] });
    await sync();
    const s = (await summary())!;
    expect([s.merged, s.claude.merged]).toEqual([180, 80]);
    expect(urls.filter(u => u.includes('/pulls?')).length).toBe(2);
  });

  it('keeps earlier credit when commits cannot be read, and says so', async () => {
    const prs = [pr({ number: 1, closed: ago(5) })];
    github({ prs, commits: { 1: [commit('s1', 'ada@example.com', ago(6), CLAUDE)] } });
    await sync();
    github({ prs, refuse: url => (url.includes('/commits?per_page') ? 429 : null) });
    expect((await sync()).errors).toEqual(['org/a pull request commits: HTTP 429']);
    const s = (await summary())!;
    expect([s.claude.merged, s.merged]).toEqual([1, 1]);
    expect(await sql.get(`SELECT department FROM github_pr_stats`)).toEqual({ department: 'Platform' });
  });

  it('keeps credit past the limit on lookups, and gets round to every pull request', async () => {
    const first = [pr({ number: 1, closed: ago(200) })];
    github({ prs: first, commits: { 1: [commit('s1', 'ada@example.com', ago(201), CLAUDE)] } });
    await sync();
    const prs = [...Array.from({ length: 110 }, (_, i) => pr({ number: 100 + i, closed: ago(1 + i) })), ...first];
    const commits = Object.fromEntries(prs.map(p => [p.number, [commit(`c${p.number}`, 'ada@example.com', p.closed_at, CLAUDE)]]));
    github({ prs, commits });
    await sync();
    expect((await summary())!.claude.merged).toBe(101); // 100 read this time, and the first one kept
    await sync();
    expect((await summary())!.claude.merged).toBe(111);
  });

  it("counts a pull request marked in its description for its author's team", async () => {
    const prs = [1, 2, 3, 4, 5, 6].map(number => pr({ number, closed: ago(number), body: number <= 3 ? CLAUDE : null }));
    github({ prs, commits: Object.fromEntries(prs.map(p => [p.number, [commit(`c${p.number}`, 'ada@example.com', p.closed_at)]])) });
    await sync();
    expect((await summary())!.teams).toEqual([{ department: 'Platform', merged: 6, claude: 3, codex: 0 }]);
  });

  it('names no team when the first commit is by someone unknown', async () => {
    github({ prs: [pr({ number: 1, closed: ago(3) })], commits: { 1: [commit('x', 'stranger@elsewhere.dev', ago(5)), commit('y', 'ben@example.com', ago(4))] } });
    await sync();
    expect(await sql.get(`SELECT department FROM github_pr_stats`)).toEqual({ department: null });
  });

  it('credits one pull request for one recorded commit, and every pull request that carries that commit', async () => {
    await sql.run(`INSERT INTO codex_actions (id, user_id, session_id, commit_count, occurred_at) VALUES ('k1', 'u-ada', 's', 1, ?)`, [S(ago(10))]);
    const at = (m: number) => new Date(Date.parse(ago(10)) + m * 60_000).toISOString();
    const prs = [1, 2, 3].map(number => pr({ number, closed: ago(number) }));
    github({ prs, commits: { 1: [commit('c1', 'ada@example.com', at(1))], 2: [commit('c2', 'ada@example.com', at(5))], 3: [commit('c3', 'ada@example.com', at(9))] } });
    await sync();
    expect((await summary())!.codex.merged).toBe(1);
    // A stacked pull request holds the same commit.
    github({ prs, commits: { 1: [commit('c1', 'ada@example.com', at(1))], 2: [commit('c1', 'ada@example.com', at(1)), commit('c2', 'ada@example.com', at(5))], 3: [commit('c3', 'ada@example.com', at(9))] } });
    await sync();
    expect((await summary())!.codex.merged).toBe(2);
  });

  it('does not credit a hand-made pull request with the commit of one marked as Claude\u2019s', async () => {
    await sql.run(`INSERT INTO github_identity_map (identity, user_id, created_at) VALUES ('login:ada', 'u-ada', 0)`);
    const t = ago(10), later = new Date(Date.parse(t) + 10 * 60_000).toISOString();
    await sql.run(`INSERT INTO code_assistant_meta (id, user_id, session_id, occurred_at, commit_count) VALUES ('cx', 'u-ada', 's', ?, 1)`, [S(t)]);
    github({ prs: [pr({ number: 1, closed: ago(2), body: CLAUDE, login: 'ada' }), pr({ number: 2, closed: ago(3), login: 'ada' })], commits: { 1: [commit('m1', 'ada@example.com', t)], 2: [commit('m2', 'ada@example.com', later)] } });
    await sync();
    expect((await summary())!.claude.merged).toBe(1);
    await sql.run(`DELETE FROM code_assistant_meta`);
  });

  it('counts a pull request once when two tracked names are the same repository', async () => {
    await sql.run(`INSERT INTO github_repo_map (repo, github_repo, created_at) VALUES ('a-worktree', 'Org/A', 0)`);
    github({ prs: [pr({ number: 1, closed: ago(1) })] });
    await sync();
    expect((await summary())!.merged).toBe(1);
  });

  it('gives one team its own pull requests, and counts Codex as no AI recorded while it is hidden', async () => {
    const prs = [1, 2, 3].map(number => pr({ number, closed: ago(number), body: number === 1 ? 'Co-authored-by: Codex <noreply@openai.com>' : number === 2 ? CLAUDE : null }));
    github({ prs, commits: { 1: [commit('a', 'ada@example.com', ago(2))], 2: [commit('b', 'ada@example.com', ago(3))], 3: [commit('c', 'ben@example.com', ago(4))] } });
    await sync();
    const team = (await summary(undefined, 'Platform'))!;
    expect([team.merged, team.claude.merged, team.codex.merged, team.rest.merged]).toEqual([2, 1, 1, 0]);
    await setConfigValue('openaiShown', 'false');
    const s = (await summary())!;
    expect([s.merged, s.claude.merged, s.codex.merged, s.rest.merged]).toEqual([3, 1, 0, 2]);
  });
});
