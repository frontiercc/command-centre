// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The scheduled retention clean-up: once a day, and after a failure not again for an hour. Every
 * attempt with archiving on uploads its files again under new names, so trying each minute would
 * fill the bucket. "Run cleanup now" does not come through here and always tries at once.
 */
import { eq } from 'drizzle-orm';
import { getConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { JOB_SKIPPED, type JobResult } from '@/lib/ingestion/job-runs';
import { runRetentionCleanup } from '@/lib/retention/cleanup';
import { CleanupNotRunError } from '@/lib/retention/lock';

export const RETRY_AFTER_SECONDS = 3600;

/**
 * `beforeDelete` is awaited between the copy and the delete, and says whether to go on. A failed
 * archive throws, so runJob records it for System health and its alert.
 */
export async function runRetentionJob(beforeDelete?: () => Promise<boolean>): Promise<JobResult> {
  const lastRun = Date.parse(await getConfigValue('retentionLastRun') || '');
  const j = schema.jobRuns;
  const [own] = await (await getTypedClient())
    .select({ failedAt: j.last_failed_at, failures: j.consecutive_failures }).from(j).where(eq(j.job_name, 'retention_cleanup'));
  const failedAt = own && Number(own.failures) > 0 && own.failedAt !== null ? Number(own.failedAt) * 1000 : null;

  if (lastRun >= Date.now() - 86_400_000) {
    // "Run cleanup now" worked after a failure: record the success, so System health stops showing the failure.
    return failedAt !== null && lastRun > failedAt ? undefined : JOB_SKIPPED;
  }
  if (failedAt !== null && Date.now() - failedAt < RETRY_AFTER_SECONDS * 1000) return JOB_SKIPPED;

  console.log('[Scheduler] Running daily retention cleanup...');
  try {
    const result = await runRetentionCleanup({ beforeDelete });
    if (result.archive_error) throw new Error(`Archive failed, so nothing was deleted: ${result.archive_error}`);
  } catch (err) {
    if (err instanceof CleanupNotRunError) return JOB_SKIPPED;
    throw err;
  }
}
