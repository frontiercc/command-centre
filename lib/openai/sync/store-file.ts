// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stores one file, leaving out only the records the database refuses, and raises its alerts.
import { badRecordReason, syncErrorText } from '@/lib/db/bad-record';
import { startAlertChecks } from '@/lib/alerts/alert-checks';
import { createFileUploadAlerts } from '@/lib/alerts/file-upload-alerts';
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

/** Starts the security checks the file's transactions saved, and raises its file upload alerts. Never awaited inside the sync. */
export function raiseAlerts(alerts: PendingAlert[]): void {
  if (alerts.some(a => a.pii.length > 0 || a.intent.length > 0)) startAlertChecks();
  for (const a of alerts) {
    if (a.files.length > 0 && (a.source === 'chatgpt_chat' || a.source === 'chatgpt_work')) {
      createFileUploadAlerts(a.userId, a.sessionId, a.files, a.source).catch((e: Error) => {
        console.error('[openai-sync] file upload alert error:', e.message);
      });
    }
  }
}
