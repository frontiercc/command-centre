// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// With no Hub address saved, a message carries no link rather than one to the reader's own machine,
// and the Metrics connector panel shows the address in the admin's browser.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import type { Alert } from '@/lib/db/queries';
import { renderAlertSlack } from '@/lib/alerts/render-slack';
import { renderAlertTeams, renderDigestTeams } from '@/lib/teams/cards';
import { renderDigestHtml, renderDigestSlack } from '@/lib/digest/render';
import { SAMPLE_DIGEST_DATA } from '@/lib/digest/sample';
import { endpointsAt } from '@/components/admin/system/connector-endpoints';

const configStore: Record<string, string> = {};
vi.mock('@/lib/config', () => ({
  getConfigValue: vi.fn(async (key: string) => configStore[key] ?? ''),
  setConfigValue: vi.fn(),
}));
const admin = { authenticated: true, role: 'admin', userId: 'u1', email: 'a@test.com' };
vi.mock('@/lib/auth/admin-auth', () => ({ requireAdmin: vi.fn(async () => admin), getAdminSession: vi.fn(async () => admin) }));
vi.mock('@/lib/connector/tokens', () => ({ listConnectorTokens: vi.fn(async () => []), mintConnectorToken: vi.fn(), revokeConnectorToken: vi.fn() }));

const alert: Alert = {
  id: 'a1', user_id: 'u1', alert_type: 'code_cost_spike', severity: 'high', title: 'Spend spike', explanation: 'Over the limit.',
  raw_evidence: null, status: 'open', generated_at: 1_790_000_000, resolved_at: null, resolved_by: null,
};
const fetchMock = vi.fn();
const posted = () => JSON.parse(fetchMock.mock.calls[0][1].body);

beforeEach(() => {
  for (const key of Object.keys(configStore)) delete configStore[key];
  Object.assign(configStore, {
    alertsSlackEnabled: 'true', alertsSlackWebhookUrl: 'https://hooks.slack.com/services/T/B/X',
    alertsTeamsEnabled: 'true', alertsTeamsWebhookUrl: 'https://prod-00.westeurope.logic.azure.com/workflows/a',
  });
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => '' });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('rendered messages', () => {
  const all = (hub: string | null) => [
    renderAlertSlack(alert, hub), renderAlertTeams(alert, hub), renderDigestSlack(SAMPLE_DIGEST_DATA, hub), renderDigestTeams(SAMPLE_DIGEST_DATA, hub), renderDigestHtml(SAMPLE_DIGEST_DATA, hub),
  ].map(m => (typeof m === 'string' ? m : JSON.stringify(m)));

  it('leave the button out with no address', () => {
    for (const m of all(null)) {
      expect(m).not.toMatch(/localhost|null\/|"actions"|Open Command Centre<|View in Command Centre/);
      expect(m).not.toContain('href=');
    }
  });
  it('link to a saved address, a local one included', () => {
    for (const hub of ['https://ccc.example.com', 'http://localhost:3001']) {
      for (const m of all(hub)) expect(m).toContain(`${hub}/`);
    }
  });
  it('keep the estimate notes in the email without the button', () => {
    const notes = renderDigestHtml({ ...SAMPLE_DIGEST_DATA, code: { ...SAMPLE_DIGEST_DATA.code!, unpricedModelCount: 2 } }, null);
    expect(notes).toContain('excludes 2 unpriced models');
  });
});

describe('alerts sent with no address saved', () => {
  it.each([
    ['Slack', async () => (await import('@/lib/alerts/notify-slack')).notifyAlertSlack(alert)],
    ['Teams', async () => (await import('@/lib/alerts/notify-teams')).notifyAlertTeams(alert)],
    ['Slack test', async () => (await import('../app/api/admin/alerts-slack/test/route')).POST(new NextRequest('http://localhost/x', { method: 'POST' }))],
    ['Teams test', async () => (await import('../app/api/admin/alerts-teams/test/route')).POST(new NextRequest('http://localhost/x', { method: 'POST' }))],
  ])('%s has no link', async (_name, send) => {
    await send();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(posted())).not.toMatch(/localhost|\/alerts/);
  });
});

describe('the address messages use', () => {
  const linked = async () => {
    fetchMock.mockClear();
    await (await import('@/lib/alerts/notify-slack')).notifyAlertSlack(alert);
    return JSON.stringify(posted());
  };
  it('is the single sign-on address when Hub URL is blank', async () => {
    configStore.ssoRedirectBaseUrl = 'https://sso.example.com/';
    expect(await linked()).toContain('"https://sso.example.com/alerts"');
  });
  it('is Hub URL when both are saved', async () => {
    configStore.ssoRedirectBaseUrl = 'https://sso.example.com';
    configStore.digestHubUrl = 'https://digest.example.com';
    expect(await linked()).toContain('"https://digest.example.com/alerts"');
  });
  it.each(['http://localhost:3001', 'http://127.0.0.1:3001', 'http://ccc.localhost:3001'])('is the sign-on address when Hub URL is %s and the other is not local', async (local) => {
    configStore.digestHubUrl = local;
    configStore.ssoRedirectBaseUrl = 'https://sso.example.com';
    expect(await linked()).toContain('"https://sso.example.com/alerts"');
  });
  it('is still localhost on a purely local install', async () => {
    configStore.digestHubUrl = 'http://localhost:3001';
    expect(await linked()).toContain('"http://localhost:3001/alerts"');
    configStore.ssoRedirectBaseUrl = 'http://localhost:3002';
    expect(await linked()).toContain('"http://localhost:3001/alerts"');
  });
  it('skips one that is not a web address', async () => {
    configStore.digestHubUrl = 'command centre';
    configStore.ssoRedirectBaseUrl = 'https://sso.example.com';
    expect(await linked()).toContain('"https://sso.example.com/alerts"');
  });
  it('is read the same way by every sender', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['lib/alerts/notify-slack.ts', 'lib/alerts/notify-teams.ts', 'lib/digest/schedule.ts', 'app/api/admin/alerts-slack/test/route.ts', 'app/api/admin/alerts-teams/test/route.ts', 'app/api/admin/digest/preview/route.ts', 'app/api/admin/digest/test/route.ts']) {
      expect(readFileSync(file, 'utf8'), file).toContain('await messageHubUrl()');
    }
  });
});

describe('the Metrics connector panel', () => {
  const get = async (headers: Record<string, string> = {}) => {
    const { GET } = await import('../app/api/admin/connector-tokens/route');
    return (await (await GET(new NextRequest('http://internal:3000/api/admin/connector-tokens', { headers }))).json()).endpoints;
  };

  it('is sent paths only, never an address read from the request', async () => {
    const endpoints = await get({ host: 'evil.example', 'x-forwarded-host': 'evil.example' });
    expect(endpoints.mcp).toBe('/api/mcp');
    expect(JSON.stringify(endpoints)).not.toMatch(/evil|internal|localhost/);
  });
  it("shows them at the address in the admin's own browser", async () => {
    expect(endpointsAt(await get(), 'https://hub.example.com')).toEqual({
      mcp: 'https://hub.example.com/api/mcp', exportSummary: 'https://hub.example.com/api/export/summary',
      exportTrends: 'https://hub.example.com/api/export/trends', exportHealth: 'https://hub.example.com/api/export/health',
    });
    expect(endpointsAt(await get(), 'http://localhost:3001').mcp).toBe('http://localhost:3001/api/mcp');
  });
  it('shows a saved address as saved', async () => {
    configStore.digestHubUrl = 'https://saved.example.com';
    expect(endpointsAt(await get(), 'https://other.example.com').mcp).toBe('https://saved.example.com/api/mcp');
  });
});
