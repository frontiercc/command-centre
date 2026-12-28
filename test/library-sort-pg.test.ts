// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Every sort option on the Skills and Connectors Board, on Postgres: each must answer, in its own
// order, with entries that tie kept in one fixed order so the pages the Board reads fit together.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { createTestDbClient } from './helpers/db';
import { boardLists } from '@/components/library/board-lists';
import type { LibraryEntry } from '@/components/library/board-types';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', email: 'a@test.com', userId: 'u1' }),
}));

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const h = await createTestDbClient();
  cleanup = h.cleanup;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = h.client;
  const { schema } = await import('@/lib/db/schema');
  await client.insert(schema.users).values([{ id: 'u1', email: 'a@test.com' }, { id: 'u2', email: 'b@test.com' }]);
  const entry = (name: string, age: number) => ({ name, type: 'skill', surface: 'cowork', source: 'org', is_published: 1, created_at: NOW - age * DAY, updated_at: NOW - age * DAY });
  const rows = await client.insert(schema.skillLibraryEntries)
    .values([entry('steady', 40), entry('rising', 30), entry('voted', 20), entry('fresh', 1)]).returning();
  const uses = (name: string, daysAgo: number, n: number) => Array.from({ length: n }, (_, i) => (
    { id: `${name}-${daysAgo}-${i}`, user_id: 'u1', session_id: 's', skill_name: name, occurred_at: NOW - daysAgo * DAY, invocation_type: 'user_typed' }));
  await client.insert(schema.coworkSkillInvocations).values([
    ...uses('steady', 20, 6), ...uses('steady', 10, 3), ...uses('steady', 2, 1), // most used, falling
    ...uses('rising', 2, 4),
  ]);
  const voted = rows.find((r: { name: string }) => r.name === 'voted').id;
  await client.insert(schema.skillLibraryVotes).values([{ entry_id: voted, voter_user_id: 'u2', voted_at: NOW }]);
});
afterAll(() => cleanup?.());

const names = async (sort: string, extra = '') => {
  const { GET } = await import('../app/api/library/route');
  const res = await GET(new NextRequest(`http://localhost/api/library?source=org&sort=${sort}${extra}`));
  expect(res.status).toBe(200);
  return ((await res.json()) as { entries: Array<{ name: string }> }).entries.map(e => e.name);
};

describe('GET /api/library sort options', () => {
  it.each([
    ['most_used', ['steady', 'rising', 'voted', 'fresh']],
    ['trending', ['rising', 'voted', 'fresh', 'steady']],
    ['most_voted', ['voted', 'steady', 'rising', 'fresh']],
    ['newest', ['fresh', 'voted', 'rising', 'steady']],
  ])('%s', async (sort, expected) => {
    expect(await names(sort)).toEqual(expected);
  });

  it('is every option the Board offers', () => {
    const src = readFileSync('components/library/BoardFilters.tsx', 'utf8');
    for (const sort of ['most_used', 'trending', 'most_voted', 'newest']) expect(src).toContain(`value="${sort}"`);
  });

  it('pages do not repeat or miss an entry', async () => {
    const paged = [];
    for (const page of [1, 2, 3, 4]) paged.push(...await names('trending', `&per_page=1&page=${page}`));
    expect(paged).toEqual(['rising', 'voted', 'fresh', 'steady']);
  });
});

describe('the Board lists', () => {
  it("keep the server's order, with Anthropic's connectors among the rest", () => {
    const e = (name: string, type: 'skill' | 'connector', source: string) => ({ name, type, source }) as LibraryEntry;
    const lists = boardLists([e('jira', 'connector', 'org'), e('gmail', 'connector', 'anthropic'), e('pdf', 'skill', 'anthropic'), e('review', 'skill', 'org'), e('crm', 'connector', 'org')]);
    expect(lists.connectors.map(x => x.name)).toEqual(['jira', 'gmail', 'crm']);
    expect(lists.anthropicConnectorCount).toBe(1);
    expect(lists.skills.map(x => x.name)).toEqual(['review']);
    expect(lists.anthropicSkills.map(x => x.name)).toEqual(['pdf']);
  });
});
