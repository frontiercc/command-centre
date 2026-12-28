// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { sql, type SQL } from 'drizzle-orm';
import { STALE_OTEL_AUTO_REASON } from '@/lib/jobs/user-cleanup';

/**
 * Whether a person was deactivated by an admin, for a users row under this alias. The daily clean-up
 * also deactivates everyone quiet for 30 days: they stay in every count, or a team's share of active
 * people would near 100% by leaving out exactly those who stopped.
 */
export function removedByAdminSql(alias = 'u'): SQL {
  const u = sql.raw(alias);
  return sql`(${u}.deactivated_at IS NOT NULL AND ${u}.deactivation_reason IS DISTINCT FROM ${STALE_OTEL_AUTO_REASON})`;
}
