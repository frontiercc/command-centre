// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Governance page's figures are kept between visits, and any change to a use case shows on the next one.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';

vi.mock('@/lib/auth/admin-auth', async (original) => ({
  ...(await original<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'a1', email: 'a@test.local', role: 'admin' })),
}));

let cleanup: () => Promise<void>;
beforeAll(async () => {
  const t = await createTestDatabase();
  cleanup = t.cleanup;
  const { setConfigValue } = await import('@/lib/config');
  await setConfigValue('useCasesEnabled', 'true');
});
afterAll(async () => { await cleanup(); });

describe('GET /api/use-cases/governance', () => {
  it('keeps the page, and shows a new, edited or deleted use case at once', async () => {
    const { GET } = await import('@/app/api/use-cases/governance/route');
    const { createUseCase, updateUseCase, deleteUseCase } = await import('@/lib/usecases/queries');
    const { getTypedClient } = await import('@/lib/db/client');
    const { schema } = await import('@/lib/db/schema');
    const bets = async () => (await (await GET(new NextRequest('http://localhost/api/use-cases/governance'))).json()).bets.map((b: { title: string }) => b.title);

    expect(await bets()).toEqual([]);
    const uc = await createUseCase({ title: 'Month-end report', status: 'confirmed' });
    await updateUseCase(uc.id, { strategic: 1 });
    expect(await bets()).toEqual(['Month-end report']);
    // Kept: a change made behind the app's back is not read on the next visit.
    await (await getTypedClient()).update(schema.useCases).set({ title: 'Changed in the database' });
    expect(await bets()).toEqual(['Month-end report']);
    await updateUseCase(uc.id, { title: 'Quarter-end report' });
    expect(await bets()).toEqual(['Quarter-end report']);
    // Prepared from start-up under the key the page asks for.
    const { warmViews } = await import('@/lib/kept-figures-warm');
    const { governanceView } = await import('@/lib/usecases/governance');
    expect((await warmViews()).map(v => v.key)).toContain((await governanceView({})).key);
    await deleteUseCase(uc.id);
    expect(await bets()).toEqual([]);
  });
});
