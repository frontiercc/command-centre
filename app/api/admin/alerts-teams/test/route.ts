// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * High-Priority Alerts -> Microsoft Teams — send test. Admin-only. Posts a
 * synthetic high-severity alert through the same renderAlertTeams +
 * postToTeamsWebhook path notifyAlertTeams uses, to the SAVED webhook URL.
 * Ignores alertsTeamsEnabled so the webhook can be checked before turning
 * the feature on.
 */
import { NextRequest, NextResponse } from 'next/server';
import { logError } from '@/lib/api/errors';
import { requireAdmin } from '@/lib/auth/admin-auth';
import { getConfigValue } from '@/lib/config';
import { messageHubUrl } from '@/lib/hub-url';
import { renderAlertTeams } from '@/lib/teams/cards';
import { postToTeamsWebhook } from '@/lib/teams/webhook';
import type { Alert } from '@/lib/db/queries';

export const dynamic = 'force-dynamic';

function sampleAlert(): Alert {
  return {
    id: 'test-alert',
    user_id: null,
    alert_type: 'code_cost_spike',
    severity: 'high',
    title: 'Test alert: Claude Code spend spike of $30.00 in 24h',
    explanation: 'This is a test notification from Command Centre. If you can see this in Teams, the webhook is configured correctly.',
    raw_evidence: null,
    status: 'open',
    generated_at: Math.floor(Date.now() / 1000),
    resolved_at: null,
    resolved_by: null,
  };
}

export async function POST(request: NextRequest) {
  const adminSession = await requireAdmin(request);
  if (!adminSession) {
    return NextResponse.json({ error: 'Forbidden: admin role required' }, { status: 403 });
  }
  const webhookUrl = (await getConfigValue('alertsTeamsWebhookUrl')) || '';
  if (!webhookUrl) {
    return NextResponse.json({ error: 'No Teams webhook URL configured. Save one first' }, { status: 400 });
  }
  const hubUrl = await messageHubUrl();
  const result = await postToTeamsWebhook(webhookUrl, renderAlertTeams(sampleAlert(), hubUrl));
  if (!result.ok) {
    logError('api/admin/alerts-teams/test', result.error ?? 'Teams post failed');
    return NextResponse.json({ error: 'Teams post failed: check the webhook URL. Details are in the server log.' }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
