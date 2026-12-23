// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Durable record of a security check that failed (lib/alerts/alert-checks.ts), so a lost alert is
 * never silent: written to error_events, which admins can see and which has its own retention.
 *
 * Its own module because the receivers' tests mock lib/alerts/pii-alerts.ts whole, which would make
 * this undefined exactly when it is needed. Never throws: a logger that throws inside a catch
 * block is worse than none.
 */
import { withoutQueryValues } from '@/lib/db/bad-record';
import { insertErrorEvents } from '@/lib/db/error-queries';

export async function recordAlertCheckFailure(
  kind: string,
  surface: string,
  messageId: string,
  error: unknown,
): Promise<void> {
  try {
    // Without the query's values: a failed write's text carries the prompt.
    const message = withoutQueryValues(error instanceof Error ? error.message : String(error));
    await insertErrorEvents([{
      severity: 'error',
      source: `otel-${surface}-receiver`,
      message: `${kind === 'pii' ? 'PII' : 'Intent'} alert write failed: ${message}`,
      stack_trace: error instanceof Error && error.stack ? withoutQueryValues(error.stack) : null,
      context_json: JSON.stringify({ surface, message_id: messageId, kind: `${kind}_alert_write_failure` }),
    }]);
  } catch {
    // The database is the thing that just failed, so recording it can fail too. The console line remains.
  }
}
