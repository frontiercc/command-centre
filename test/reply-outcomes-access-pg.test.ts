// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Who may open a person's missed answers, and who also sees the prompt text in them.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';

const session = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const logAccess = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/auth/admin-auth', async importOriginal => ({ ...(await importOriginal<object>()), getAdminSession: async () => session.value }));
vi.mock('@/lib/audit/log', async importOriginal => ({ ...(await importOriginal<object>()), logAccess }));

let cleanup: () => Promise<void>;
let GET: typeof import('@/app/api/pulse/reply-outcomes/route').GET;
interface Body { outcomes: { missed: number } | null; misses: Array<{ prompt: string | null; note: string | null }>; promptsShown?: boolean }

/** `email` signs in as that person; the sales and finance people each have one missed answer. */
const open = async (role: string, department: string | null, asked: string | null, email = 'other@test.local') => {
  session.value = { authenticated: true, userId: 'viewer1', email, role, department };
  const res = await GET(new NextRequest(`http://localhost/api/pulse/reply-outcomes?surface=code&scope=me${asked ? `&userId=${asked}` : ''}`));
  return { status: res.status, body: await res.json() as Body };
};

beforeAll(async () => {
  const t = await createTestDatabase();
  cleanup = t.cleanup;
  ({ GET } = await import('@/app/api/pulse/reply-outcomes/route'));
  await t.sql.run(`INSERT INTO users (id, email, department) VALUES ('sales1', 'sales1@test.local', 'Sales'), ('fin1', 'fin1@test.local', 'Finance'), ('none1', 'none1@test.local', NULL)`);
  for (const user of ['sales1', 'fin1']) {
    await t.sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, occurred_at, reply_opening, reply_outcome, miss_reason, miss_note)
      VALUES (?, ?, ?, 'code_user_message', 'code', 'otel', ?, ?, 'ok', 'gave_up', 'blocked', 'could not finish')`, [`m-${user}`, `s-${user}`, user, `Fix the build for ${user}`, Math.floor(Date.now() / 1000) - 3600]);
  }
});
afterAll(async () => { await cleanup(); });
beforeEach(() => logAccess.mockClear());

describe("GET /api/pulse/reply-outcomes for one person's missed answers", () => {
  it('shows people their own, prompts included, with no access log', async () => {
    const { status, body } = await open('pulse', 'Sales', null, 'sales1@test.local');
    expect(status).toBe(200);
    expect(body.misses).toMatchObject([{ prompt: 'Fix the build for sales1', note: 'could not finish' }]);
    expect(logAccess).not.toHaveBeenCalled();
  });
  it('refuses another department, no department, and a viewer', async () => {
    expect((await open('pulse', 'Sales', 'fin1')).status).toBe(403);
    // Two people without a department are not colleagues.
    expect((await open('code', null, 'none1')).status).toBe(403);
    // A viewer sees organisation figures, not a person's, even in their own department.
    expect((await open('viewer', 'Finance', 'fin1')).status).toBe(403);
  });
  it('gives a colleague in the same department the figures but not the prompts', async () => {
    const { status, body } = await open('pulse', 'Sales', 'sales1');
    expect(status).toBe(200);
    expect(body.outcomes!.missed).toBe(1);
    expect(body.misses).toMatchObject([{ prompt: null, note: null }]);
    expect(body.promptsShown).toBe(false);
  });
  it("shows a manager prompts from their own department only, and logs the read", async () => {
    const own = await open('manager', 'Sales', 'sales1');
    expect(own.body.misses).toMatchObject([{ prompt: 'Fix the build for sales1' }]);
    expect(logAccess).toHaveBeenCalledTimes(1);
    logAccess.mockClear();
    const other = await open('manager', 'Sales', 'fin1');
    expect(other.body.misses).toMatchObject([{ prompt: null, note: null }]);
    expect(logAccess).not.toHaveBeenCalled();
  });
  it('shows an admin everyone, and logs the read', async () => {
    const { body } = await open('admin', null, 'fin1');
    expect(body.misses).toMatchObject([{ prompt: 'Fix the build for fin1' }]);
    expect(logAccess).toHaveBeenCalledTimes(1);
  });
});
