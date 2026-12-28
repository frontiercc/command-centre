// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * High-priority alert -> Microsoft Teams. Same rule as Slack
 * (lib/alerts/notify-slack.ts): severity high or critical, alertsTeamsEnabled
 * on and a webhook saved; called once per swept row by the hourly sweep, which
 * nulls raw_evidence first. Never throws.
 */
import { getConfigValue } from '@/lib/config';
import { messageHubUrl } from '@/lib/hub-url';
import type { Alert } from '@/lib/db/queries';
import { severityAtLeast } from '@/lib/alerts/severity';
import { renderAlertTeams } from '@/lib/teams/cards';
import { postToTeamsWebhook } from '@/lib/teams/webhook';

/** Null when posted or not wanted; the reason when the post failed, for the sweep to retry and report. */
export async function notifyAlertTeams(alert: Alert): Promise<string | null> {
  if (!severityAtLeast(alert.severity, 'high')) return null;
  try {
    if ((await getConfigValue('alertsTeamsEnabled')) !== 'true') return null;
    const webhookUrl = (await getConfigValue('alertsTeamsWebhookUrl')) || '';
    if (!webhookUrl) return null;
    const hubUrl = await messageHubUrl();
    const result = await postToTeamsWebhook(webhookUrl, renderAlertTeams(alert, hubUrl));
    if (!result.ok) {
      console.error(`[alerts-teams] failed to notify Teams for alert ${alert.id}: ${result.error}`);
      return result.error ?? 'failed';
    }
    return null;
  } catch (err) {
    console.error(`[alerts-teams] unexpected error notifying Teams for alert ${alert.id}: ${err instanceof Error ? err.message : String(err)}`);
    return err instanceof Error ? err.message : String(err);
  }
}
