// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Files by category on Admin, File Uploads counts the same files as the list below it: the chosen
// product's, and those whose name matches the search.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDbClient } from './helpers/db';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  requireAdmin: async () => ({ userId: 'u1', role: 'admin' }),
}));

const NOW = Math.floor(Date.now() / 1000);
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const h = await createTestDbClient();
  cleanup = h.cleanup;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = h.client;
  const { schema } = await import('@/lib/db/schema');
  await client.insert(schema.users).values([{ id: 'u1', email: 'a@test.com' }]);
  const session = (id: string, source: string, files: string[]) => ({ id, conversation_id: id, org_id: 'o', user_id: 'u1', source, started_at: NOW - 3600, files_uploaded: JSON.stringify(files) });
  await client.insert(schema.coworkSessions).values([
    session('c1', 'otel', ['Budget 2026.xlsx', 'plan.docx']),
    session('g1', 'chatgpt_chat', ['budget notes.docx', 'photo.png', 'script.py']),
  ]);
});
afterAll(() => cleanup?.());

async function mix(q: string) {
  const { GET } = await import('../app/api/admin/files/route');
  const body = await (await GET(new NextRequest(`http://localhost/api/admin/files${q}`))).json() as { files: unknown[]; fileCategoryMix: Array<{ category: string; count: number; share: number }> };
  return { listed: body.files.length, counted: body.fileCategoryMix.reduce((n, m) => n + m.count, 0), counts: Object.fromEntries(body.fileCategoryMix.map(m => [m.category, m.count])) };
}

describe('GET /api/admin/files, files by category', () => {
  it('counts every file with no filter', async () => {
    expect(await mix('')).toMatchObject({ listed: 5, counted: 5 });
  });
  it('follows the product', async () => {
    expect(await mix('?product=claude_cowork')).toEqual({ listed: 2, counted: 2, counts: { 'Spreadsheets & tabular data': 1, 'Documents & reports': 1 } });
  });
  it('follows the search, whatever the case', async () => {
    expect(await mix('?search=BUDGET')).toEqual({ listed: 2, counted: 2, counts: { 'Spreadsheets & tabular data': 1, 'Documents & reports': 1 } });
  });
  it('follows both together', async () => {
    expect(await mix('?product=chatgpt_chat&search=budget')).toEqual({ listed: 1, counted: 1, counts: { 'Documents & reports': 1 } });
  });
});
