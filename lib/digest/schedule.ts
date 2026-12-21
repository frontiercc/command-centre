// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Weekly Exec Digest — Monday scheduler job.
 *
 * Decides whether the digest is due (`shouldSendDigest`) and runs the job
 * (`runDigestJob`): build the content and deliver it over whichever channels
 * are configured. A channel that fails is tried again an hour later, on its
 * own, up to MAX_TRIES, into Tuesday if need be. `digestLastSentWeek` means
 * somebody was sent it: a week given up on, or addressed to nobody, is not one.
 * A failure is thrown, so System health shows it.
 */
import { getConfigValue, setConfigValue } from '@/lib/config';
import { isSmtpConfigured } from '@/lib/email/smtp';
import { weekStart } from '@/lib/pulse/period';
import { buildDigest } from '@/lib/digest/build';
import { sendDigest, type DigestChannel } from '@/lib/digest/deliver';

const DEFAULT_SEND_HOUR_UTC = 7;
const DEFAULT_HUB_URL = 'http://localhost:3001';
const MAX_TRIES = 3;
const RETRY_AFTER_S = 60 * 60;

/** This week's delivery so far, once a try has not gone to every channel. */
interface WeekState { week: number; sent: DigestChannel[]; failed: DigestChannel[]; tries: number; lastTry: number; gaveUp: boolean }

export async function getWeekState(now: number): Promise<WeekState> {
  const fresh: WeekState = { week: weekStart(now), sent: [], failed: [], tries: 0, lastTry: 0, gaveUp: false };
  try {
    const s = JSON.parse((await getConfigValue('digestWeekState')) || 'null') as WeekState | null;
    return s && s.week === fresh.week && Array.isArray(s.sent) && Array.isArray(s.failed) ? s : fresh;
  } catch {
    return fresh;
  }
}

async function getSendHourUtc(): Promise<number> {
  const raw = parseInt(await getConfigValue('digestSendHourUtc'), 10);
  return Number.isNaN(raw) ? DEFAULT_SEND_HOUR_UTC : raw;
}

async function hasChannelConfigured(): Promise<boolean> {
  const slackConfigured = !!(await getConfigValue('digestSlackWebhookUrl'))
    || !!(await getConfigValue('digestTeamsWebhookUrl'));
  const emailConfigured = (await isSmtpConfigured()) && !!(await getConfigValue('digestRecipients'));
  return slackConfigured || emailConfigured;
}

/**
 * True iff the digest is enabled, at least one delivery channel is
 * configured, this calendar week hasn't already been sent, and it's Monday UTC
 * at/after the configured send hour or an hour since a try that failed.
 */
export async function shouldSendDigest(now: number): Promise<boolean> {
  if ((await getConfigValue('digestEnabled')) !== 'true') return false;
  if (!(await hasChannelConfigured())) return false;

  if ((await getConfigValue('digestLastSentWeek')) === String(weekStart(now))) return false;

  const state = await getWeekState(now);
  if (state.gaveUp) return false;
  if (state.lastTry > 0) return now - state.lastTry >= RETRY_AFTER_S;

  const d = new Date(now * 1000);
  return d.getUTCDay() === 1 && d.getUTCHours() >= (await getSendHourUtc()); // 1 = Monday
}

/**
 * Run the digest job when due. No-op (with a log line) when not due, when
 * there is nothing to send, or when it's not yet time. Throws when a channel
 * failed, after recording what was sent, so only the failed one is retried.
 */
export async function runDigestJob(now: number = Math.floor(Date.now() / 1000)): Promise<{ skipped: boolean }> {
  if (!(await shouldSendDigest(now))) return { skipped: true };

  const data = await buildDigest(now);
  if (!data) {
    console.log('[Digest] Nothing to send for the completed week, skipping.');
    return { skipped: true };
  }

  const hubUrl = (await getConfigValue('digestHubUrl')) || DEFAULT_HUB_URL;
  const state = await getWeekState(now);
  const result = await sendDigest(data, hubUrl, state.sent);

  console.log(`[Digest] Delivery result: email: ${result.email}, slack: ${result.slack}, teams: ${result.teams}`);
  const channels = ['email', 'slack', 'teams'] as const;
  const failed = channels.filter(c => result[c] === 'failed');
  const sent = [...state.sent, ...channels.filter(c => result[c] === 'sent')];
  // Addressed to nobody uses no try: once the addresses are put right, it goes.
  const tries = state.tries + (failed.length > 0 ? 1 : 0);
  const gaveUp = tries >= MAX_TRIES;
  if (sent.length > 0 && (failed.length === 0 || gaveUp)) await setConfigValue('digestLastSentWeek', String(weekStart(now)));
  if (failed.length === 0 && sent.length > 0) return { skipped: false };

  await setConfigValue('digestWeekState', JSON.stringify({ week: weekStart(now), sent, failed, tries, lastTry: now, gaveUp } satisfies WeekState));
  if (failed.length === 0) throw new Error('Weekly digest sent to nobody: none of the recipients is a valid email address. It will be tried again in an hour.');
  throw new Error(`Weekly digest not delivered to ${failed.join(' or ')} (${result.errors.join('; ')}). ${gaveUp ? `Given up for this week after ${MAX_TRIES} tries.` : 'It will be tried again in an hour.'}`);
}
