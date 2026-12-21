// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Microsoft Teams delivery: the Adaptive Cards, the Workflows message envelope,
// the alert notifier's gates and the digest's Teams channel.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Alert } from '@/lib/db/queries';
import type { DigestData } from '@/lib/digest/build';
import { renderAlertTeams, renderDigestTeams } from '@/lib/teams/cards';
import { teamsMessage } from '@/lib/teams/webhook';
import { renderDigestSlack } from '@/lib/digest/render';

const configStore: Record<string, string> = {};
vi.mock('@/lib/config', () => ({
  getConfigValue: vi.fn((key: string) => configStore[key] ?? ''),
}));

const fetchMock = vi.fn();
const HUB = 'https://ccc.example.com';
const TEAMS_URL = 'https://prod-00.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke';

function alert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: 'a1', user_id: 'u1', alert_type: 'code_cost_spike', severity: 'high',
    title: 'Spend spike', explanation: 'Sam Taylor spent $240 in 24 hours.', raw_evidence: '{"secret":"never"}',
    status: 'open', generated_at: 1_790_000_000, resolved_at: null, resolved_by: null,
    ...overrides,
  };
}

function digest(overrides: Partial<DigestData> = {}): DigestData {
  return {
    weekStart: Date.UTC(2026, 5, 22) / 1000,
    weekEnd: Date.UTC(2026, 5, 29) / 1000,
    code: { spendUsd: null, spendDeltaPct: null, spendIsPartlyEstimated: true, unpricedModelCount: 2, commits: 42, prs: 7, engagedHours: null, activeUsers: 12 },
    cowork: { classifiedEvents: 300, eventsDeltaPct: -0.1, tier3Count: 20, tier3DeltaPct: 0.25, activeUsers: 30 },
    anomaly: null, briefingExcerpt: null, useCases: null, coaching: [{ dept: 'Finance', count: 1 }],
    ...overrides,
  } as DigestData;
}

beforeEach(() => {
  for (const key of Object.keys(configStore)) delete configStore[key];
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 202, text: async () => '' });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('Adaptive Cards', () => {
  it('wraps a card as a Workflows message with one adaptive attachment', () => {
    const msg = teamsMessage(renderAlertTeams(alert(), HUB)) as { type: string; attachments: Array<{ contentType: string; content: { type: string } }> };
    expect(msg.type).toBe('message');
    expect(msg.attachments).toHaveLength(1);
    expect(msg.attachments[0].contentType).toBe('application/vnd.microsoft.card.adaptive');
    expect(msg.attachments[0].content.type).toBe('AdaptiveCard');
  });

  it('never carries an alert\u2019s evidence, and links to the Alerts page', () => {
    const card = renderAlertTeams(alert(), HUB);
    const json = JSON.stringify(card);
    expect(json).not.toContain('secret');
    expect(json).toContain('Spend spike');
    expect(json).toContain(`${HUB}/alerts`);
  });

  it('keeps the digest\u2019s null rules: unpriced spend and unmeasured hours are said so, never zero', () => {
    const json = JSON.stringify(renderDigestTeams(digest(), HUB));
    expect(json).toContain('not priced');
    expect(json).toContain('not measured');
    expect(json).toContain('excludes 2 unpriced models.');
    expect(json).toContain('Finance: 1 coaching opportunity');
    expect(json).not.toContain('$0.00');
  });

  it('leaves out a section with no data', () => {
    const json = JSON.stringify(renderDigestTeams(digest({ code: null, cowork: null, coaching: null }), HUB));
    expect(json).not.toContain('Developer Pulse');
    expect(json).not.toContain('Work Pulse');
  });
});

describe('text from data in a card', () => {
  it('cannot carry a disguised link', () => {
    const json = JSON.stringify(renderAlertTeams(alert({ title: '[Sign in again](https://evil.example/login)', explanation: 'File "[open][x]" was uploaded' }), HUB));
    expect(json).not.toMatch(/\]\(|\]\[/);
    expect(json).toContain('https://evil.example/login'); // still shown, as plain words
  });
  it('is cut to a length Teams and Slack accept, and says how much is left out', () => {
    const atRisk = Array.from({ length: 250 }, (_, i) => ({ title: `A use case with quite a long name, number ${i}`, quietWeeks: 3, owner: 'Sam Taylor' }));
    const data = digest({ useCases: { atRisk, newlyAdopted: [], newlyAtRisk: [] } } as unknown as Partial<DigestData>);
    expect(JSON.stringify(renderDigestTeams(data, HUB)).length).toBeLessThan(10_000);
    expect(JSON.stringify(renderDigestTeams(data, HUB))).toContain('and 230 more in Command Centre');
    const slack = renderDigestSlack(data, HUB) as { blocks: Array<{ text?: { text: string } }> };
    expect(Math.max(...slack.blocks.map(b => b.text?.text.length ?? 0))).toBeLessThanOrEqual(3000);
  });
});

describe('notifyAlertTeams', () => {
  const enable = () => { configStore.alertsTeamsEnabled = 'true'; configStore.alertsTeamsWebhookUrl = TEAMS_URL; };

  it('posts a high or critical alert when switched on with a webhook', async () => {
    const { notifyAlertTeams } = await import('@/lib/alerts/notify-teams');
    enable();
    await notifyAlertTeams(alert({ severity: 'critical' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(TEAMS_URL);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).type).toBe('message');
  });

  it('posts nothing for a medium alert, when switched off, or with no webhook', async () => {
    const { notifyAlertTeams } = await import('@/lib/alerts/notify-teams');
    enable();
    await notifyAlertTeams(alert({ severity: 'medium' }));
    configStore.alertsTeamsEnabled = 'false';
    await notifyAlertTeams(alert());
    configStore.alertsTeamsEnabled = 'true';
    configStore.alertsTeamsWebhookUrl = '';
    await notifyAlertTeams(alert());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never throws when Teams refuses', async () => {
    const { notifyAlertTeams } = await import('@/lib/alerts/notify-teams');
    enable();
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => 'bad card' });
    await expect(notifyAlertTeams(alert())).resolves.toBe('webhook responded 400: bad card');
  });
});

describe('sendDigest to Teams', () => {
  it('sends to Teams when a webhook is saved, and skips it otherwise', async () => {
    const { sendDigest } = await import('@/lib/digest/deliver');
    expect((await sendDigest(digest(), HUB)).teams).toBe('skipped');
    configStore.digestTeamsWebhookUrl = TEAMS_URL;
    const r = await sendDigest(digest(), HUB);
    expect(r.teams).toBe('sent');
    expect(fetchMock).toHaveBeenCalledWith(TEAMS_URL, expect.anything());
  });

  it('records a refused Teams post as failed with the reason', async () => {
    const { sendDigest } = await import('@/lib/digest/deliver');
    configStore.digestTeamsWebhookUrl = TEAMS_URL;
    fetchMock.mockResolvedValue({ ok: false, status: 400, text: async () => 'bad card' });
    const r = await sendDigest(digest(), HUB);
    expect(r.teams).toBe('failed');
    expect(r.errors.join(' ')).toContain('teams: webhook responded 400');
  });
});
