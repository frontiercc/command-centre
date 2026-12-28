// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Weekly Exec Digest — delivery.
 *
 * Sends the already-rendered digest (lib/digest/render.ts) over email and/or
 * Slack. Each channel is independent: unconfigured -> 'skipped', any error
 * -> 'failed' with the message captured (never thrown), and both channels
 * are attempted even if one fails. No new email transport is created here —
 * email reuses the exact nodemailer factory + SMTP config keys already used
 * by lib/email/smtp.ts (password reset) so there is a single source of
 * truth for SMTP wiring.
 */
import { getConfigValue } from '@/lib/config';
import { createTransport, isSmtpConfigured } from '@/lib/email/smtp';
import type { DigestData } from '@/lib/digest/build';
import { renderDigestHtml, renderDigestSlack } from '@/lib/digest/render';
import { postToSlackWebhook } from '@/lib/slack/webhook';
import { renderDigestTeams } from '@/lib/teams/cards';
import { postToTeamsWebhook } from '@/lib/teams/webhook';

const DAY = 86400;

export type DigestChannel = 'email' | 'slack' | 'teams';
/** Longer than an alert's: a slow answer to a digest that did arrive would have it sent twice. */
const DIGEST_TIMEOUT_MS = 20_000;

export interface DeliveryResult {
  email: 'sent' | 'skipped' | 'failed';
  slack: 'sent' | 'skipped' | 'failed';
  teams: 'sent' | 'skipped' | 'failed';
  errors: string[];
}

// Same shape check used elsewhere for "does this look like an email" —
// intentionally simple (basic shape only, not full RFC 5322 validation).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseRecipients(raw: string): string[] {
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(s => s.length > 0 && EMAIL_RE.test(s));
}

function formatDateRange(weekStart: number, weekEnd: number): string {
  const start = new Date(weekStart * 1000);
  const end = new Date((weekEnd - DAY) * 1000); // weekEnd is exclusive; last day is Sunday
  const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(start)}–${fmt(end)}`;
}

async function deliverEmail(data: DigestData, hubUrl: string | null, errors: string[]): Promise<'sent' | 'skipped' | 'failed'> {
  if (!(await isSmtpConfigured())) return 'skipped';

  const recipients = parseRecipients((await getConfigValue('digestRecipients')) || '');
  if (recipients.length === 0) return 'skipped';

  try {
    const fromName = (await getConfigValue('smtpFromName')) || 'Frontier Command Centre';
    const fromAddress = await getConfigValue('smtpFromAddress');
    const dateRange = formatDateRange(data.weekStart, data.weekEnd);
    const html = renderDigestHtml(data, hubUrl);

    const transport = await createTransport();
    await transport.sendMail({
      from: `"${fromName}" <${fromAddress}>`,
      to: recipients.join(', '),
      subject: `Your AI week: ${dateRange}`,
      html,
    });
    return 'sent';
  } catch (err) {
    errors.push(`email: ${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}

async function deliverSlack(data: DigestData, hubUrl: string | null, errors: string[]): Promise<'sent' | 'skipped' | 'failed'> {
  const webhookUrl = (await getConfigValue('digestSlackWebhookUrl')) || '';
  if (!webhookUrl) return 'skipped';

  try {
    const payload = renderDigestSlack(data, hubUrl);
    const result = await postToSlackWebhook(webhookUrl, payload, { timeoutMs: DIGEST_TIMEOUT_MS });
    if (!result.ok) {
      errors.push(`slack: ${result.error}`);
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    errors.push(`slack: ${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}

async function deliverTeams(data: DigestData, hubUrl: string | null, errors: string[]): Promise<'sent' | 'skipped' | 'failed'> {
  const webhookUrl = (await getConfigValue('digestTeamsWebhookUrl')) || '';
  if (!webhookUrl) return 'skipped';
  try {
    const result = await postToTeamsWebhook(webhookUrl, renderDigestTeams(data, hubUrl), { timeoutMs: DIGEST_TIMEOUT_MS });
    if (!result.ok) {
      errors.push(`teams: ${result.error}`);
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    errors.push(`teams: ${err instanceof Error ? err.message : String(err)}`);
    return 'failed';
  }
}

/**
 * Deliver a rendered digest over email, Slack and/or Microsoft Teams. Each channel is
 * attempted independently and never throws — failures are captured in
 * `errors` and reflected in the per-channel status. `already` names channels
 * that have this week's digest and are left alone. With no `hubUrl` saved the digest carries no link.
 */
export async function sendDigest(data: DigestData, hubUrl: string | null, already: readonly DigestChannel[] = []): Promise<DeliveryResult> {
  const errors: string[] = [];

  const [email, slack, teams] = await Promise.all([
    already.includes('email') ? 'skipped' as const : deliverEmail(data, hubUrl, errors),
    already.includes('slack') ? 'skipped' as const : deliverSlack(data, hubUrl, errors),
    already.includes('teams') ? 'skipped' as const : deliverTeams(data, hubUrl, errors),
  ]);

  return { email, slack, teams, errors };
}
