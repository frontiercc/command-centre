// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A target that cannot be a per cent is refused when it is saved, rather than saved and ignored.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const saveConfig = vi.fn();
vi.mock('@/lib/config', () => ({ saveConfig: (...a: unknown[]) => saveConfig(...a), getAllConfig: vi.fn(async () => ({})), AppConfig: {} }));
vi.mock('@/lib/auth/admin-auth', () => ({
  requireAdmin: vi.fn(async () => ({ userId: 'u1', email: 'a@b.c' })),
  getAdminSession: vi.fn(async () => ({ authenticated: true, userId: 'u1', email: 'a@b.c' })),
}));
vi.mock('@/lib/audit/log', () => ({ logAccess: vi.fn(async () => {}) }));

const save = async (body: Record<string, unknown>) => {
  const { POST } = await import('../app/api/config/route');
  return POST(new NextRequest('http://localhost/api/config', { method: 'POST', body: JSON.stringify(body) }));
};

describe('saving targets', () => {
  beforeEach(() => vi.clearAllMocks());
  it.each(['150', '-1', 'abc'])('refuses %s', async v => {
    const res = await save({ targetFirstTimePct: v });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'targetFirstTimePct must be between 0 and 100' });
    expect(saveConfig).not.toHaveBeenCalled();
  });
  it('accepts 0 to 100 and blank', async () => {
    expect((await save({ targetFirstTimePct: '60', targetHardlyUsedPct: '0', targetCodeDeepPct: '100', targetDeptRealWorkPct: '' })).status).toBe(200);
    expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ targetFirstTimePct: '60', targetDeptRealWorkPct: '' }));
  });
});
