// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Skills overview for somebody with two sign-in accounts: one department, by the shared rule (the
// oldest account that names one), and each Board entry of theirs listed once.
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import type { TestSql } from './helpers/sql';
import { createTestDatabase } from './helpers/db';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...await orig<typeof import('@/lib/auth/admin-auth')>(),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@test.local', department: null }),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  const now = Math.floor(Date.now() / 1000);
  await sql.run(`INSERT INTO users (id, email, display_name) VALUES ('u1', 'u1@test.local', 'Maya')`);
  const login = (id: string, department: string | null, at: number) => sql.run(
    `INSERT INTO admin_users (id, email, password_hash, role, department, linked_cowork_user_id, created_at) VALUES (?, ?, 'x', 'pulse', ?, 'u1', ?)`,
    [id, `${id}@test.local`, department, at]);
  await login('z-first', 'Finance', 100);
  await login('a-second', 'Sales', 200);
  await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, surface, source, occurred_at) VALUES ('i1', 's', 'u1', 'solo', 'cowork', 'otel', ?)`, [now - 60]);
  await sql.run(`INSERT INTO skill_library_entries (name, type, source, is_published, author_user_id) VALUES ('forgotten', 'skill', 'org', 1, 'u1')`);
}, 240_000);
afterAll(async () => cleanup());

it('shows one department and each unused entry once', async () => {
  const { GET } = await import('@/app/api/pulse/skills-overview/route');
  const body = await (await GET(new NextRequest('http://localhost/api/pulse/skills-overview'))).json();
  expect(body.sole).toEqual([expect.objectContaining({ name: 'solo', department: 'Finance' })]);
  expect(body.unused.map((u: { name: string }) => u.name)).toEqual(['forgotten']);
  expect(body.unusedOf).toBe(1);
});
