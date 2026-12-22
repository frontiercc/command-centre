// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stores one file, leaving out only the records the database refuses, and raises its alerts.
import { badRecordReason, syncErrorText } from '@/lib/db/bad-record';
import { createIntentAlerts } from '@/lib/alerts/intent-alerts';
import { createPiiAlertsWithDedup } from '@/lib/alerts/pii-alerts';
import { recordPiiAlertFailure } from '@/lib/alerts/pii-alert-failure';
import { createFileUploadAlerts } from '@/lib/alerts/file-upload-alerts';
import { OPENAI_SOURCE_LABELS } from '../sources';
import type { TypedClient } from './store-rows';
import type { OpenAiSyncStats } from './stats';
import { type PendingAlert, storeRecords } from './store-records';
import { interpretReply } from './interpret';

/**
 * One file, in one transaction. When PostgreSQL refuses a record in it, the file is stored again a
 * record at a time, leaving out only what it refuses, so one record never holds up the log behind it.
 */
export async function storeFile(
  client: TypedClient, records: unknown[], floors: { cowork: number; code: number }, stats: OpenAiSyncStats,
  userCache: Map<string, string>, excluded: ReadonlySet<string>,
): Promise<PendingAlert[]> {
  const before = structuredClone(stats);
  try {
    return await storeRecords(client, records, floors, stats, userCache, excluded);
  } catch (err) {
    if (!badRecordReason(err)) throw err;
  }
  Object.assign(stats, before);
  userCache.clear(); // people the undone transaction created no longer exist
  const alerts: PendingAlert[] = [];
  let refused = 0, reason = '';
  // Replies last, in time order, as storeRecords would.
  const replyTime = new Map(records.map(r => [r, interpretReply(r, floors)?.occurredAt ?? 0]));
  for (const record of [...records].sort((a, b) => replyTime.get(a)! - replyTime.get(b)!)) {
    const kept = structuredClone(stats);
    try {
      alerts.push(...await storeRecords(client, [record], floors, stats, userCache, excluded));
    } catch (err) {
      if (!badRecordReason(err)) throw err;
      Object.assign(stats, kept);
      userCache.clear();
      refused++;
      reason = syncErrorText(err);
    }
  }
  if (refused > 0) stats.errors.push(`${refused} ${refused === 1 ? 'record' : 'records'} could not be stored: ${reason}`);
  return alerts;
}

/** Same as the OTel receivers: never awaited inside the sync, never lost silently. */
export function raiseAlerts(alerts: PendingAlert[]): void {
  for (const a of alerts) {
    if (a.pii.length > 0) {
      createPiiAlertsWithDedup(a.userId, a.pii, a.text, a.messageId, a.surface, a.via ?? `${OPENAI_SOURCE_LABELS[a.source]} (OpenAI Compliance API)`).catch((e: Error) => {
        console.error('[openai-sync] pii alert error:', e.message);
        void recordPiiAlertFailure(a.surface, a.messageId, e);
      });
    }
    if (a.intent.length > 0) {
      createIntentAlerts(a.userId, a.surface, a.messageId, a.text, a.intent, OPENAI_SOURCE_LABELS[a.source]).catch((e: Error) => {
        console.error('[openai-sync] intent alert error:', e.message);
      });
    }
    if (a.files.length > 0 && (a.source === 'chatgpt_chat' || a.source === 'chatgpt_work')) {
      createFileUploadAlerts(a.userId, a.sessionId, a.files, a.source).catch((e: Error) => {
        console.error('[openai-sync] file upload alert error:', e.message);
      });
    }
  }
}
