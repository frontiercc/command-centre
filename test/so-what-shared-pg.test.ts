// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What So What finds on its own is shared between copies of the Hub, decisions recorded or not, and
// rebuilt by the scheduler from the figures as they are then, never from an earlier visit's rows.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';

let people = 2;
vi.mock('@/lib/auth/admin-auth', async (original) => ({
  ...(await original<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'a1', email: 'a@test.local', role: 'admin' })),
}));
vi.mock('@/lib/pulse/cowork/work-groups', async (original) => ({
  ...(await original<typeof import('@/lib/pulse/cowork/work-groups')>()),
  loadWorkData: vi.fn(async () => ({ people })),
  peopleFrom: () => [],
  groupsByTeam: () => [{ department: 'Sales' }, { department: 'Finance' }],
}));
vi.mock('@/lib/pulse/cowork/so-what-finds', () => ({ getWorkFinds: vi.fn(async (_vendor: string, data: { people: number }) => ({ people: data.people })) }));
vi.mock('@/lib/pulse/cowork/so-what', async (original) => ({
  ...(await original<typeof import('@/lib/pulse/cowork/so-what')>()),
  buildSoWhat: ({ finds }: { finds: unknown }) => ({ finds }),
  workDecisions: () => [{ card: 'standard', department: 'Sales' }, { card: 'time', department: '' }],
}));
vi.mock('@/lib/pulse/targets', () => ({ targetRowsFor: async () => [] }));

let cleanup: () => Promise<void>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any;
beforeAll(async () => {
  const { createTestDbClient } = await import('./helpers/db');
  ({ client: db, cleanup } = await createTestDbClient('postgres'));
});
afterAll(async () => { await cleanup(); });

describe('So What finds, shared', () => {
  it('saves them with decisions recorded, and refreshes them from the rows of the day', async () => {
    const { shareFigures, refreshKeptFigures } = await import('@/lib/kept-figures');
    const { rawAll } = await import('@/lib/db/raw');
    const { deserialize } = await import('node:v8');
    const { gunzipSync } = await import('node:zlib');
    const { sql } = await import('drizzle-orm');
    shareFigures(true);
    const { GET } = await import('@/app/api/pulse/so-what/route');
    const visit = async () => (await (await GET(new NextRequest('http://localhost/api/pulse/so-what'))).json()).finds;
    const saved = async () => (await rawAll<{ value: Buffer }>(db, sql`SELECT value FROM shared_figures WHERE key LIKE 'so-what-finds:%'`)).map(r => deserialize(gunzipSync(r.value)));

    expect(await visit()).toEqual({ people: 2 });
    await vi.waitFor(async () => expect(await saved()).toEqual([{ people: 2 }]));

    // Someone is erased, on another copy of the Hub; the scheduler then refreshes what was visited.
    people = 1;
    const { withTx } = await import('@/lib/db/with-tx');
    const { clearSharedFigures } = await import('@/lib/shared-figures');
    await withTx(db, tx => clearSharedFigures(tx, ''));
    await refreshKeptFigures();
    await vi.waitFor(async () => expect(await saved()).toEqual([{ people: 1 }]));
    expect(await visit()).toEqual({ people: 1 });
  });
});
