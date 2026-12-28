// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Access Audit Log's CSV holds every matching entry, once each, newest first; the list on
// screen stays at the latest 500.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDbClient } from './helpers/db';

vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', email: 'a@test.com', userId: 'u1' }),
}));

const TOTAL = 2500;
let cleanup: () => Promise<void>;
let GET: (r: NextRequest) => Promise<Response>;

beforeAll(async () => {
  ({ cleanup } = await createTestDbClient());
  const { getAuditClient } = await import('@/lib/db/client');
  const { accessAuditLogPg } = await import('@/lib/db/schema-audit');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = (await getAuditClient()) as any;
  // Many share a second, as entries written together do, so the order between pages is put to the test.
  await client.insert(accessAuditLogPg).values(Array.from({ length: TOTAL }, (_, i) => ({
    actor_id: 'u1', actor_email: 'a@test.com', resource: i % 2 ? 'events' : 'alerts', action: 'READ', outcome: 'success',
    detail: i === 0 ? '=1+1, "x"' : null, occurred_at: 1_790_000_000 + Math.floor(i / 700),
  })));
  ({ GET } = await import('../app/api/access-audit/route'));
});
afterAll(() => cleanup?.());

const csv = async (q = '') => {
  const res = await GET(new NextRequest(`http://localhost/api/access-audit?format=csv${q}`));
  expect(res.status).toBe(200);
  return (await res.text()).trimEnd().split('\n');
};

describe('GET /api/access-audit', () => {
  it('exports every entry once, newest first', async () => {
    const [header, ...rows] = await csv();
    expect(header).toBe('id,actor_id,actor_email,actor_ip,resource,action,outcome,detail,occurred_at');
    expect(rows).toHaveLength(TOTAL);
    const ids = rows.map(r => Number(r.split(',')[0]));
    expect(new Set(ids).size).toBe(TOTAL);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    // Spreadsheet formulas stay marked as text.
    expect(rows[TOTAL - 1]).toContain(`"'=1+1, ""x"""`);
  });

  it('exports only what the filters match, on every page', async () => {
    const rows = (await csv('&resource=events')).slice(1);
    expect(rows).toHaveLength(TOTAL / 2);
    expect(rows.every(r => r.includes(',events,'))).toBe(true);
    expect((await csv('&resource=nothing'))).toHaveLength(1);
  });

  it('lists the latest 500 on screen', async () => {
    const rows = await (await GET(new NextRequest('http://localhost/api/access-audit'))).json() as Array<{ id: number }>;
    expect(rows).toHaveLength(500);
    expect(rows[0].id).toBe(TOTAL);
  });
});
