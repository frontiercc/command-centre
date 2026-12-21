// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Pull requests Claude helped write: the pure rules (lib/pulse/code/github-pr-assist.ts) and the
// GitHub sync writing them on Postgres, with fetch mocked. Descriptions and commit messages are
// read in memory only; nothing but times and the flag is stored.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { marksClaude, prAssistance, summarisePrs } from '@/lib/pulse/code/github-pr-assist';

describe('marksClaude', () => {
  it('spots Claude Code\u2019s attribution in a description or commit message', () => {
    expect(marksClaude('Fixes the export.\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)')).toBe(true);
    expect(marksClaude('fix: export\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>')).toBe(true);
    expect(marksClaude('fix: export\n\nco-authored-by: Claude <someone@example.com>')).toBe(true);
  });
  it('does not count a mention of Claude in ordinary text', () => {
    expect(marksClaude('Asked Claude about this but wrote it by hand')).toBe(false);
    expect(marksClaude('Co-authored-by: Claudia Rossi <claudia@example.com>')).toBe(false);
    expect(marksClaude(null)).toBe(false);
  });
});

describe('prAssistance', () => {
  it('prefers Claude when any signal shows it, then Codex from a matched commit', () => {
    expect(prAssistance({ body: null, commitMessages: ['x', 'Co-Authored-By: Claude <noreply@anthropic.com>'], commitTools: [] })).toBe('claude');
    expect(prAssistance({ body: null, commitMessages: [], commitTools: [null, 'claude'] })).toBe('claude');
    expect(prAssistance({ body: null, commitMessages: [], commitTools: ['codex', 'claude'] })).toBe('claude');
    expect(prAssistance({ body: null, commitMessages: [], commitTools: ['codex'] })).toBe('codex');
    expect(prAssistance({ body: 'plain', commitMessages: ['plain'], commitTools: [null] })).toBeNull();
    expect(prAssistance({ body: null, commitMessages: ['fix\n\nCo-authored-by: Codex <noreply@openai.com>'], commitTools: [] })).toBe('codex');
    expect(prAssistance({ body: 'Co-authored-by: Codex <noreply@openai.com>', commitMessages: ['Co-Authored-By: Claude <noreply@anthropic.com>'], commitTools: [] })).toBe('claude');
  });
});

describe('summarisePrs', () => {
  it('splits merged and closed pull requests and takes the median time to merge', () => {
    const h = 3600;
    const s = summarisePrs([
      { created_at: 0, closed_at: 2 * h, merged_at: 2 * h, assisted: 'claude' },
      { created_at: 0, closed_at: 10 * h, merged_at: 10 * h, assisted: 'claude' },
      { created_at: 0, closed_at: 4 * h, merged_at: 4 * h, assisted: 'claude' },
      { created_at: 0, closed_at: h, merged_at: null, assisted: 'claude' },
      { created_at: 0, closed_at: 30 * h, merged_at: 30 * h, assisted: null },
      { created_at: 0, closed_at: 5 * h, merged_at: null, assisted: null },
    ], 30);
    expect(s.claude).toEqual({ merged: 3, closedUnmerged: 1, medianHoursToMerge: 4 });
    expect(s.rest).toEqual({ merged: 1, closedUnmerged: 1, medianHoursToMerge: 30 });
    expect(s.codex.medianHoursToMerge).toBeNull();
    expect(s.merged).toBe(4);
    expect(s.teams).toEqual([]);
  });

  it('lists teams with at least three merged pull requests, by who helped', () => {
    const row = (assisted: string | null, department: string | null, merged = true) => ({ created_at: 0, closed_at: 1, merged_at: merged ? 1 : null, assisted, department });
    const s = summarisePrs([
      row('claude', 'Platform'), row('codex', 'Platform'), row(null, 'Platform'), row(null, 'Platform', false),
      row('claude', 'Data'), row('claude', 'Data'), row(null, null),
    ], 30);
    expect(s.teams).toEqual([{ department: 'Platform', merged: 3, claude: 1, codex: 1 }]);
  });
});

// ── The sync, on Postgres ──
const DAY_MS = 86_400_000;
const iso = (daysAgo: number, hh = 10) => new Date(Date.now() - daysAgo * DAY_MS).toISOString().slice(0, 11) + `${String(hh).padStart(2, '0')}:00:00Z`;
const SECRET = 'fix: rotate the payroll export key';

const PRS = [
  { number: 1, created_at: iso(5, 9), closed_at: iso(5, 15), merged_at: iso(5, 15), body: 'Adds caching.\n\n\ud83e\udd16 Generated with [Claude Code](https://claude.com/claude-code)' },
  { number: 2, created_at: iso(4, 8), closed_at: iso(3, 8), merged_at: iso(3, 8), body: SECRET },
  { number: 3, created_at: iso(3, 8), closed_at: iso(3, 9), merged_at: null, body: null },
  { number: 4, created_at: iso(80), closed_at: iso(70), merged_at: iso(70), body: null },
];
const PR_COMMITS: Record<number, unknown[]> = {
  1: [{ commit: { message: 'cache', author: { email: 'ada@example.com', date: iso(5, 9) } }, author: null }],
  2: [{ commit: { message: `${SECRET}\n\nCo-Authored-By: Claude <noreply@anthropic.com>`, author: { email: 'ada@example.com', date: iso(4, 9) } }, author: null }],
  3: [{ commit: { message: SECRET, author: { email: 'ada@example.com', date: iso(3, 8) } }, author: null }],
};

let sql: import('./helpers/sql').TestSql;
let cleanup: () => Promise<void>;

describe('runGithubSync pull requests (postgres)', () => {
  beforeAll(async () => {
    const { createTestDatabase } = await import('./helpers/db');
    const t = await createTestDatabase();
    sql = t.sql; cleanup = t.cleanup;
    const { setConfigValue } = await import('@/lib/config');
    await setConfigValue('githubToken', 'ghp_test');
  }, 180_000);
  afterAll(async () => { if (cleanup) await cleanup(); });

  it('stores each closed pull request\u2019s times and who helped, and nothing else', async () => {
    await sql.run(`INSERT INTO users (id, email, department) VALUES ('u-ada', 'ada@example.com', 'Platform')`);
    await sql.run(`INSERT INTO github_repo_map (repo, github_repo, created_at) VALUES ('org/a', 'org/a', 0)`);
    const calls: string[] = [];
    const original = global.fetch;
    global.fetch = (async (url: string) => {
      calls.push(url);
      const m = /\/pulls\/(\d+)\/commits/.exec(url);
      const json = m ? PR_COMMITS[Number(m[1])] ?? [] : url.includes('/pulls?') ? PRS : [];
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => json };
    }) as unknown as typeof fetch;
    try {
      const { runGithubSync } = await import('@/lib/pulse/code/github-sync');
      expect(await runGithubSync()).toEqual({ synced: 1, failed: 0, errors: [] });
    } finally {
      global.fetch = original;
    }
    // PR 1 is marked in its description, but its author's login is not known, so its commits say whose team it is.
    expect(calls.some(u => u.includes('/pulls/1/commits'))).toBe(true);
    const rows = await sql.all<{ pr_number: number; assisted: string | null; merged_at: number | null }>(
      `SELECT pr_number, assisted, merged_at FROM github_pr_stats ORDER BY pr_number`);
    expect(rows.map(r => [r.pr_number, r.assisted, r.merged_at !== null])).toEqual([[1, 'claude', true], [2, 'claude', true], [3, null, false]]);
    expect(JSON.stringify(await sql.all(`SELECT * FROM github_pr_stats`))).not.toContain('payroll');
    // The author's department comes from the first commit's author (no login mapped); nothing names them.
    const depts = await sql.all<{ pr_number: number; department: string | null }>(`SELECT pr_number, department FROM github_pr_stats ORDER BY pr_number`);
    expect(depts).toEqual([{ pr_number: 1, department: 'Platform' }, { pr_number: 2, department: 'Platform' }, { pr_number: 3, department: 'Platform' }]);
    expect(JSON.stringify(await sql.all(`SELECT * FROM github_pr_stats`))).not.toContain('ada');

    const { getPrAssistSummary } = await import('@/lib/pulse/code/github-prs');
    const s = (await getPrAssistSummary())!;
    expect(s.claude.merged).toBe(2);
    expect(s.rest).toMatchObject({ merged: 0, closedUnmerged: 1 });
  });
});
