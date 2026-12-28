// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A use case's departments come from the real list, whatever capitals they were typed in, because
// judging compares them with people's departments exactly. Postgres.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import { matchDepartments } from '@/lib/usecases/department-names';

const session = { authenticated: true, role: 'manager', userId: 'm1', email: 'm@test.local' };
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => session,
}));

let cleanup: () => Promise<void>;
beforeAll(async () => {
  const db = await createTestDatabase();
  cleanup = db.cleanup;
  await db.sql.run(`INSERT INTO users (id, email, department) VALUES ('u1', 'u1@t.local', 'Finance'), ('u2', 'u2@t.local', ' '), ('u3', 'u3@t.local', NULL)`);
  await db.sql.run(`INSERT INTO admin_users (id, email, password_hash, role, department) VALUES ('a1', 'a1@t.local', 'x', 'pulse', 'Legal'), ('a2', 'a2@t.local', 'x', 'pulse', 'Finance')`);
  const { saveConfig } = await import('@/lib/config');
  await saveConfig({ useCasesEnabled: 'true' });
}, 120_000);
afterAll(async () => cleanup?.());

const req = (url: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

describe('matchDepartments', () => {
  it('takes the real spelling, and sets aside names nobody has', () => {
    expect(matchDepartments(['finance', ' LEGAL ', 'Marketing', 'Finance'], ['Finance', 'Legal'])).toEqual({ known: ['Finance', 'Legal'], unknown: ['Marketing'] });
  });
});

describe('departments on use cases', () => {
  it('lists the departments people are in, for the picker', async () => {
    const { GET } = await import('@/app/api/use-cases/departments/route');
    expect(await (await GET(req('/api/use-cases/departments'))).json()).toEqual(['Finance', 'Legal']);
    session.role = 'viewer';
    expect((await GET(req('/api/use-cases/departments'))).status).toBe(403);
    session.role = 'manager';
  });

  it('are stored in the real spelling when created and when changed', async () => {
    const { POST } = await import('@/app/api/use-cases/route');
    const created = await (await POST(req('/api/use-cases', 'POST', { title: 'T', description: 'D', departments: ['finance'] }))).json();
    expect(created.departments).toEqual(['Finance']);
    const { PATCH } = await import('@/app/api/use-cases/[id]/route');
    const edited = await (await PATCH(req(`/api/use-cases/${created.id}`, 'PATCH', { title: 'T2', description: 'D2', departments: ['LEGAL'], surfaces: ['code'] }), { params: Promise.resolve({ id: created.id }) })).json();
    expect(edited).toMatchObject({ title: 'T2', description: 'D2', departments: ['Legal'], surfaces: ['code'] });
  });
});
