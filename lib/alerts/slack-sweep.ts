// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Hourly sweep of the alerts table for high-priority Slack and Microsoft Teams
 * notification.
 * Deliberately source-agnostic — reads the alerts table directly rather
 * than hooking any generator's insert call, so it covers every alert
 * source (the 6 deterministic generators, the LLM anomaly detector in
 * lib/anthropic/ai.ts, and any future one) with zero per-source wiring.
 *
 * The data cursor (alertsSlackSweepCursor) always advances past whatever
 * was examined this run, independent of alertsSlackEnabled — each notifier
 * itself decides whether a considered alert is actually pushed. This means
 * turning the feature on later never retroactively floods the channel with
 * a backlog; only alerts generated from that point forward are ever seen.
 *
 * A post that fails is tried again on later sweeps, on that channel only, up
 * to MAX_TRIES, and the run is reported as failed so System health shows it
 * until a later sweep has no failure.
 */
import { and, asc, eq, gt, inArray, lt, or } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { notifyAlertSlack } from '@/lib/alerts/notify-slack';
import { notifyAlertTeams } from '@/lib/alerts/notify-teams';
import type { Alert } from '@/lib/db/queries';

const HOUR = 60 * 60;

// Caps how many rows a single sweep will notify. Without this, an instance
// down for a while (flag on) or a burst hour of high/critical alerts could
// return dozens of rows, each posted with up to postToSlackWebhook's 5s
// timeout — holding the shared scheduler's runCycle for minutes and delaying
// every job after it. The cursor advances past the last EXAMINED row, so a
// backlog larger than this cap simply drains over multiple hourly cycles.
const SWEEP_BATCH_LIMIT = 50;
/** Times an alert is posted to a channel that keeps failing, counting the first. */
const MAX_TRIES = 3;
/** Failed posts in a row after which a channel is left until the next sweep (each can take 5 seconds). */
const GIVE_UP_AFTER = 3;
/** Failed posts remembered for the next sweep. */
const RETRY_LIMIT = 200;

type Channel = 'slack' | 'teams';
interface Retry { id: string; channel: Channel; tries: number }
const CHANNELS: Record<Channel, (alert: Alert) => Promise<string | null>> = { slack: a => notifyAlertSlack(a), teams: a => notifyAlertTeams(a) };

// raw_evidence is deliberately overwritten to null (never forwarded from
// the DB row) rather than relying on a renderer simply not reading it —
// this makes "the sweep never lets raw_evidence reach the notifier" a
// structural guarantee, not an accident of what the renderer happens to
// ignore.
const withoutEvidence = (rows: object[]) => rows.map(r => ({ ...r, raw_evidence: null })) as Alert[];

/**
 * High and critical alerts after the cursor, oldest first. The cursor is the
 * last examined alert's time and id ("1790000000|<id>"), so alerts sharing a
 * second are not lost at the cap; a bare time (before 1.8.0) means from then.
 * The current second is left for the next sweep: more may still land in it.
 */
async function getHighPriorityAlertsAfter(cursor: string, now: number): Promise<Alert[]> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const [time, ...id] = cursor.split('|');
  const at = Number(time), after = id.join('|');
  const rows = await db
    .select()
    .from(a)
    .where(and(
      inArray(a.severity, ['high', 'critical']), lt(a.generated_at, now),
      or(gt(a.generated_at, at), and(eq(a.generated_at, at), gt(a.id, after))),
    ))
    .orderBy(asc(a.generated_at), asc(a.id))
    .limit(SWEEP_BATCH_LIMIT);
  return withoutEvidence(rows);
}

async function readRetries(): Promise<Retry[]> {
  try {
    const list: unknown = JSON.parse((await getConfigValue('alertsSweepRetry')) || '[]');
    return Array.isArray(list) ? list.filter((r): r is Retry => typeof r?.id === 'string' && (r.channel === 'slack' || r.channel === 'teams') && Number.isInteger(r.tries)) : [];
  } catch {
    return [];
  }
}

/** `skipped`: not due yet, so the scheduler records nothing and a failure stays on show until the next sweep. */
export async function runAlertSlackSweepJob(at?: number): Promise<{ swept: number; skipped?: boolean }> {
  let now = at ?? Math.floor(Date.now() / 1000);
  const lastRun = await getConfigValue('alertsSlackSweepLastRun');
  if (lastRun && Number(lastRun) > now - HOUR) {
    return { swept: 0, skipped: true };
  }

  const cursorRaw = await getConfigValue('alertsSlackSweepCursor');

  if (!cursorRaw) {
    // First run: bootstrap to now rather than backfilling history — enabling
    // the feature must never retroactively flood the channel.
    await setConfigValue('alertsSlackSweepCursor', String(now));
    await setConfigValue('alertsSlackSweepLastRun', String(now));
    return { swept: 0 };
  }
  await setConfigValue('alertsSlackSweepLastRun', String(now));
  // An alert raised by the job just before this one is seconds old at most: let its second pass, so it goes now.
  if (at === undefined) {
    await new Promise(r => setTimeout(r, 2000));
    now = Math.floor(Date.now() / 1000);
  }

  const failed: Retry[] = [];
  const inARow: Record<Channel, number> = { slack: 0, teams: 0 };
  let posts = 0, dropped = 0, reason = '';
  let toRetry = await readRetries();
  // Saved as each post fails or is retried, so a restart part way neither repeats nor loses one.
  const saveRetries = () => setConfigValue('alertsSweepRetry', JSON.stringify([...failed, ...toRetry]));
  const wait = async (r: Retry) => {
    failed.push(r);
    if (failed.length + toRetry.length > RETRY_LIMIT) { (toRetry.length ? toRetry : failed).shift(); dropped++; }
    await saveRetries();
  };
  const post = async (alert: Alert, channel: Channel, triesBefore: number) => {
    // A channel that is down is not tried again this sweep; what it missed waits, with no try used.
    if (inARow[channel] >= GIVE_UP_AFTER) { await wait({ id: alert.id, channel, tries: triesBefore }); return; }
    const error = await CHANNELS[channel](alert);
    if (!error) { inARow[channel] = 0; return; }
    inARow[channel]++;
    posts++;
    reason = `${channel === 'slack' ? 'Slack' : 'Teams'}: ${error}`;
    if (triesBefore + 1 < MAX_TRIES) await wait({ id: alert.id, channel, tries: triesBefore + 1 });
    else dropped++;
  };

  if (toRetry.length > 0) {
    const db = await getTypedClient();
    const rows = withoutEvidence(await db.select().from(schema.alerts).where(inArray(schema.alerts.id, [...new Set(toRetry.map(r => r.id))])));
    const byId = new Map(rows.map(r => [r.id, r]));
    while (toRetry.length > 0) {
      const [r, ...rest] = toRetry;
      toRetry = rest;
      const alert = byId.get(r.id); // cleared since: nothing to send
      if (alert) await post(alert, r.channel, r.tries);
      await saveRetries();
    }
  }

  const rows = await getHighPriorityAlertsAfter(cursorRaw, now);
  for (const alert of rows) {
    // Moved on before posting, so a restart part way through does not post the whole batch again.
    await setConfigValue('alertsSlackSweepCursor', `${alert.generated_at}|${alert.id}`);
    await post(alert, 'slack', 0);
    await post(alert, 'teams', 0);
  }

  if (posts > 0) {
    throw new Error(`${posts} alert ${posts === 1 ? 'post' : 'posts'} failed (${reason}). ${failed.length} will be tried again${dropped ? `; ${dropped} given up` : ''}.`);
  }
  return { swept: rows.length };
}
