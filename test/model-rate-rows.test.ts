// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Rates tab: only prices that differ from the built-in ones are stored, a price is never
// saved blank or as 0 throughout, and the page can tell the hub's own prices from built-in ones.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

let stored = '{}';
vi.mock('@/lib/config', async orig => ({
  ...await orig<typeof import('@/lib/config')>(),
  getConfigValue: async (key: string) => (key === 'codeModelRates' ? stored : ''),
  setConfigValue: async (key: string, value: string) => { if (key === 'codeModelRates') stored = value; },
}));
vi.mock('@/lib/auth/admin-auth', async orig => ({
  ...await orig<typeof import('@/lib/auth/admin-auth')>(),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a', email: 'a@test.local' }),
}));

import { DEFAULT_RATES, getCodeModelRates } from '@/lib/pulse/code/rates';
import { blankRow, ownRates, ratesFromRows, rowOf } from '@/lib/pulse/code/rate-rows';
import { PUT } from '@/app/api/pulse/code/rates/route';

const put = (rates: unknown) => PUT(new NextRequest('http://localhost/api/pulse/code/rates', { method: 'PUT', body: JSON.stringify({ rates }) }));
const mine = { in: 2, out: 8, cacheWrite: 2.5, cacheRead: 0.2 };
const zero = { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 };

beforeEach(() => { stored = '{}'; });

describe('saving model rates', () => {
  it('stores only what differs from the built-in price', async () => {
    expect((await put({ ...DEFAULT_RATES, 'my-model': mine, 'claude-opus-5': mine })).status).toBe(200);
    expect(JSON.parse(stored)).toEqual({ 'my-model': mine, 'claude-opus-5': mine });
  });

  it('refuses a model priced at 0 throughout, and leaves what was stored', async () => {
    stored = JSON.stringify({ 'my-model': mine });
    const res = await put({ 'my-model': mine, 'free-model': zero });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('free-model has no price');
    expect(JSON.parse(stored)).toEqual({ 'my-model': mine });
  });

  it('reading leaves stored prices as they are, the same as the built-in one or not', async () => {
    stored = JSON.stringify({ 'claude-opus-5': DEFAULT_RATES['claude-opus-5'], 'claude-sonnet-5': mine });
    const rates = await getCodeModelRates();
    expect(rates['claude-sonnet-5']).toEqual(mine);
    expect(JSON.parse(stored)['claude-opus-5']).toEqual(DEFAULT_RATES['claude-opus-5']);
  });
});

describe('rows on the page', () => {
  it('a new row starts blank and cannot be saved until every price is typed', () => {
    const row = blankRow('new-model');
    expect(row.in).toBe('');
    expect(ratesFromRows([row])).toEqual({ error: 'Enter all four prices for new-model.' });
    expect(ratesFromRows([{ ...row, in: '1' }])).toHaveProperty('error');
    expect(ratesFromRows([{ ...row, in: '0', out: '0', cacheWrite: '0', cacheRead: '0' }])).toHaveProperty('error');
    expect(ratesFromRows([{ ...row, in: '1', out: '5', cacheWrite: '0', cacheRead: '0' }]))
      .toEqual({ rates: { 'new-model': { in: 1, out: 5, cacheWrite: 0, cacheRead: 0 } } });
  });

  it('leaves out an untouched row, and refuses a price with no model or a model listed twice', () => {
    expect(ratesFromRows([blankRow()])).toEqual({ rates: {} });
    expect(ratesFromRows([{ ...blankRow(), in: '1' }])).toHaveProperty('error');
    expect(ratesFromRows([rowOf('m', mine), rowOf('m', mine)])).toEqual({ error: 'm is listed twice.' });
  });

  it('built-in prices survive the page unchanged, so none of them is stored', () => {
    const typed = ratesFromRows(Object.entries(DEFAULT_RATES).map(([m, r]) => rowOf(m, r)));
    expect('rates' in typed && ownRates(typed.rates, DEFAULT_RATES)).toEqual({});
  });
});
