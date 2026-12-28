// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The report's alert counts, worked out here and written into the report as given, so the model
 * never counts. Every alert raised in the report's period and still on record is counted, by where it
 * stands now. Closed alerts are deleted by retention, and an administrator can delete them sooner, so a
 * count is never given as every alert there was.
 */
import { and, gte, lt, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { departmentMembersSql } from '@/lib/pulse/department-members';

export interface AlertCounts { open: number; acknowledged: number; resolved: number; dismissed: number; total: number }

export async function countAlertsInPeriod(from: number, until: number, department?: string): Promise<AlertCounts> {
  const db = await getTypedClient();
  const a = schema.alerts;
  const rows = await db
    .select({ status: a.status, n: sql<number | string>`count(*)` })
    .from(a)
    .where(and(gte(a.generated_at, from), lt(a.generated_at, until), department ? sql`${a.user_id} IN (${departmentMembersSql(department)})` : undefined))
    .groupBy(a.status);
  const of = (s: string) => Number(rows.find(r => r.status === s)?.n ?? 0);
  return {
    open: of('open'), acknowledged: of('acknowledged'), resolved: of('resolved'), dismissed: of('dismissed'),
    total: rows.reduce((sum, r) => sum + Number(r.n), 0),
  };
}

/** How many days closed alerts are kept, when the period starts before that, and whether all of it does. Null when none does. */
export async function closedAlertsDeletedAfter(from: number, until: number, nowS = Math.floor(Date.now() / 1000)): Promise<{ days: number; all: boolean } | null> {
  // The same setting, default and minimum as the clean-up (lib/retention/cleanup.ts).
  const days = Math.max(7, parseInt(await getConfigValue('retentionAlertsDays') || '90', 10));
  const cutoff = nowS - days * 86400;
  return from < cutoff ? { days, all: until <= cutoff } : null;
}

export function renderAlertSection(c: AlertCounts, periodStart: string, periodEnd: string, opts: { department?: string; deleted: { days: number; all: boolean } | null }): string {
  const who = opts.department ? ` in ${opts.department}` : '';
  const gone = opts.deleted === null
    ? 'Closed alerts that have been deleted are not counted.'
    : `Resolved and dismissed alerts older than ${opts.deleted.days} days are deleted, so those from ${opts.deleted.all ? '' : 'the earlier part of '}this period are not counted.`;
  if (c.total === 0) return `## Alerts Summary\n\nNo alerts raised${who} from ${periodStart} to ${periodEnd} are still on record. ${gone}`;
  return `## Alerts Summary

Alerts still on record, raised${who} from ${periodStart} to ${periodEnd}, by where each stands now. ${gone}

| Status | Alerts |
|--------|--------|
| Open | ${c.open} |
| Acknowledged | ${c.acknowledged} |
| Resolved | ${c.resolved} |
| Dismissed | ${c.dismissed} |
| Total on record | ${c.total} |`;
}

/** What a report with a department chosen says at the top: only its alerts are narrowed. */
export function departmentNote(department: string, hasAlerts: boolean): string {
  return hasAlerts
    ? `> **Department: ${department}.** Only the alerts are for this department. Everything else covers the whole organisation.\n\n`
    : `> **Whole organisation.** ${department} was chosen, but only alerts can be limited to a department and this report has none.\n\n`;
}
