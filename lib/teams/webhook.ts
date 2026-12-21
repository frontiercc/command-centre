// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Microsoft Teams delivery through a Teams Workflows webhook (the "When a
 * Teams webhook request is received" workflow, which replaced Office 365
 * connectors). The workflow takes a message with one Adaptive Card
 * attachment. Same POST as Slack (lib/slack/webhook.ts): https only, 5-second
 * timeout, never throws.
 */
import { postToSlackWebhook, type SlackPostResult } from '@/lib/slack/webhook';

export type AdaptiveCard = { type: 'AdaptiveCard'; version: string; body: object[]; actions?: object[]; $schema?: string; msteams?: object };

/** The message a Teams Workflows webhook expects, wrapping one Adaptive Card. */
export function teamsMessage(card: AdaptiveCard): object {
  return {
    type: 'message',
    attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', contentUrl: null, content: card }],
  };
}

export async function postToTeamsWebhook(url: string, card: AdaptiveCard, opts: { timeoutMs?: number } = {}): Promise<SlackPostResult> {
  return postToSlackWebhook(url, teamsMessage(card), opts);
}
