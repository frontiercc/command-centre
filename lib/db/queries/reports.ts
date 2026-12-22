// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stored reports, and which of them only admins and managers may read.
import { desc, eq } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';

export interface Report {
  id: string;
  report_type: string;
  period_start: string;
  period_end: string;
  generated_by: string | null;
  content_md: string;
  content_summary: string | null;
  generated_at: number;
  /** 1 when the report holds a section only admins and managers may read (FinOps, Spend Review). */
  manager_only?: number;
}

/**
 * Whether a stored report holds a section only admins and managers may read.
 * The flag is set when the report is generated; the headings catch a report
 * stored before the flag existed (migration 0035 marks those too).
 */
export function reportIsManagerOnly(r: Pick<Report, 'content_md'> & { manager_only?: number | null }): boolean {
  if (Number(r.manager_only) === 1) return true;
  const md = r.content_md ?? '';
  return md.includes('## Cost & Chargeback') || md.includes('### Spend Review:');
}

// ─── Reports ──────────────────────────────────────────────────────────────

/**
 * Stored reports, newest first. `includeManagerOnly: false` (anyone who is not
 * an admin or manager) leaves out reports holding a cost section, which name
 * people's spend.
 */
export async function getReports(limit: number = 200, opts: { includeManagerOnly?: boolean } = {}): Promise<Report[]> {
  const db = await getTypedClient();
  const r = schema.reports;
  const includeManagerOnly = opts.includeManagerOnly ?? true;
  const rows = await db.select().from(r)
    .where(includeManagerOnly ? undefined : eq(r.manager_only, 0))
    .orderBy(desc(r.generated_at)).limit(limit);
  const list = rows as Report[];
  return includeManagerOnly ? list : list.filter(x => !reportIsManagerOnly(x));
}

export async function getReportById(id: string, opts: { includeManagerOnly?: boolean } = {}): Promise<Report | undefined> {
  const db = await getTypedClient();
  const r = schema.reports;
  const rows = await db.select().from(r).where(eq(r.id, id)).limit(1);
  const report = rows[0] as Report | undefined;
  if (report && (opts.includeManagerOnly ?? true) === false && reportIsManagerOnly(report)) return undefined;
  return report;
}

export async function insertReport(report: Omit<Report, 'generated_at'>): Promise<void> {
  const db = await getTypedClient();
  const r = schema.reports;
  await db.insert(r).values({
    id: report.id,
    report_type: report.report_type,
    period_start: report.period_start,
    period_end: report.period_end,
    generated_by: report.generated_by,
    content_md: report.content_md,
    content_summary: report.content_summary,
    manager_only: report.manager_only ?? 0,
  });
}
