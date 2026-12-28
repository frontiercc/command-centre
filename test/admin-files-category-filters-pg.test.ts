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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;

beforeAll(async () => {
  const h = await createTestDbClient();
  cleanup = h.cleanup;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = h.client;
  db = client;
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

describe('GET /api/admin/files, more files than the list shows', () => {
  it('finds an older file by name, and says when the list is cut', async () => {
    const { schema } = await import('@/lib/db/schema');
    const { GET } = await import('../app/api/admin/files/route');
    const get = async (q: string) => (await GET(new NextRequest(`http://localhost/api/admin/files${q}`))).json() as Promise<{ files: Array<{ filename: string }>; cut: boolean }>;
    expect((await get('')).cut).toBe(false);
    const row = (id: string, at: number, files: string[]) => ({ id, conversation_id: id, org_id: 'o', user_id: 'u1', source: 'otel', started_at: at, files_uploaded: JSON.stringify(files) });
    await db.insert(schema.coworkSessions).values([
      row('old', NOW - 5 * 86400, ['Q3 "final"_100%.pdf']),
      ...Array.from({ length: 510 }, (_, i) => row(`n${i}`, NOW - 60 - i, [`note-${i}.txt`])),
    ]);
    const all = await get('');
    expect(all.cut).toBe(true);
    expect(all.files.map(f => f.filename)).not.toContain('Q3 "final"_100%.pdf');
    // Quotes, underscores and percent signs are searched for as they are.
    for (const q of ['q3 "FINAL"', '_100%']) {
      const found = await get(`?search=${encodeURIComponent(q)}`);
      expect(found.files.map(f => f.filename)).toEqual(['Q3 "final"_100%.pdf']);
      expect(found.cut).toBe(false);
    }
  });
});
