// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The board pack is about one scope from top to bottom: the organisation for an admin, their own
// department for a manager. Every figure in it follows that, and follows "Show ChatGPT and Codex".
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';

const session = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock('@/lib/auth/admin-auth', async importOriginal => ({ ...(await importOriginal<object>()), getAdminSession: async () => session.value }));

const NOW = Math.floor(Date.now() / 1000);
let sql: TestSql, cleanup: () => Promise<void>;
let GET: typeof import('@/app/api/pulse/board-pack/route').GET;
let setConfigValue: typeof import('@/lib/config').setConfigValue;
type Outcomes = { answers: number; byOutcome: { first_time: number } } | null;
interface Pack { scope: string | null; headline: Record<'code' | 'cowork', { targets: Array<{ key: string; value: number | null }>; outcomes: Outcomes; byPlatform: unknown }>; prs: { merged: number; codex: { merged: number } } | null }

const pack = async (role: string, department: string | null) => {
  session.value = { authenticated: true, userId: 'a1', email: 'a@acme.example', role, department };
  const res = await GET(new NextRequest('http://localhost/api/pulse/board-pack'));
  return { status: res.status, body: await res.json() as Pack & { error?: string } };
};

beforeAll(async () => {
  const t = await (await import('./helpers/db')).createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  ({ GET } = await import('@/app/api/pulse/board-pack/route'));
  ({ setConfigValue } = await import('@/lib/config'));
  await sql.run(`INSERT INTO users (id, email, department) VALUES ('s', 's@acme.example', 'Sales'), ('f', 'f@acme.example', 'Finance')`);
  // Sales: nothing worked first time. Finance: everything did. Codex is Finance's.
  for (const [user, outcome, source] of [['s', 'gave_up', 'otel'], ['f', 'first_time', 'codex']]) {
    for (let i = 0; i < 40; i++) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at, reply_opening, reply_outcome, miss_reason)
        VALUES (?, ?, ?, 'code_user_message', 'code', ?, 'x', ?, 'ok', ?, ?)`, [`${user}${i}`, `${user}-s${i}`, user, source, NOW - 86_400, outcome, outcome === 'gave_up' ? 'blocked' : null]);
    }
  }
  await sql.run(`INSERT INTO github_repo_map (repo, github_repo, created_at) VALUES ('r', 'o/r', 0)`);
  for (const [n, dept, who] of [[1, 'Sales', 'claude'], [2, 'Finance', 'codex'], [3, 'Finance', null]] as const) {
    await sql.run(`INSERT INTO github_pr_stats (repo, pr_number, created_at, closed_at, merged_at, assisted, department, synced_at) VALUES ('r', ?, ?, ?, ?, ?, ?, 0)`, [n, NOW - 90_000, NOW - 86_400, NOW - 86_400, who, dept]);
  }
  await setConfigValue('targetFirstTimePct', '60');
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });

describe('GET /api/pulse/board-pack', () => {
  it("gives a manager their own department's figures throughout", async () => {
    const { body } = await pack('manager', 'Sales');
    expect(body.scope).toBe('Sales');
    expect(body.headline.code.outcomes).toMatchObject({ answers: 40, byOutcome: { first_time: 0 } });
    expect(body.headline.code.targets.find(t => t.key === 'first_time')!.value).toBe(0);
    expect(body.prs!.merged).toBe(1);
  });
  it('gives an admin the organisation', async () => {
    const { body } = await pack('admin', 'Sales');
    expect(body.scope).toBeNull();
    expect(body.headline.code.outcomes).toMatchObject({ answers: 80, byOutcome: { first_time: 40 } });
    expect(body.headline.code.targets.find(t => t.key === 'first_time')!.value).toBe(0.5);
    expect(body.prs).toMatchObject({ merged: 3, codex: { merged: 1 } });
  });
  it('tells a manager with no department why there is nothing', async () => {
    const { status, body } = await pack('manager', null);
    expect(status).toBe(403);
    expect(body.error).toContain('Your account has no department');
  });
  it('leaves Codex out of every figure while it is hidden', async () => {
    await setConfigValue('openaiShown', 'false');
    const { body } = await pack('admin', null);
    expect(body.headline.code).toMatchObject({ outcomes: { answers: 40, byOutcome: { first_time: 0 } }, byPlatform: null });
    expect(body.headline.code.targets.find(t => t.key === 'first_time')!.value).toBe(0);
    expect(body.prs).toMatchObject({ merged: 3, codex: { merged: 0 } });
    await setConfigValue('openaiShown', 'true');
  });
});
