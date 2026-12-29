// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * What the people who did no top-two-tier work in a product were doing, behind the Work Pulse card,
 * its "See who" list and the department page, so they always agree. Each person counts once, and
 * people an admin deactivated are left out.
 *
 *  - adminOnly: at least MIN_JUDGED_TO_NAME judged tasks in the window (in the chosen view), and
 *    nothing judged in the top two tiers in ANY product: Claude, ChatGPT, or a Claude Code or Codex
 *    session. The only group ever named.
 *  - tooLittle: no such work anywhere, and fewer judged tasks than that, or none.
 *  - elsewhere: such work in another product than one they used in this view.
 */
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { PC_MESSAGE } from '@/lib/pulse/classification-message';
import { vendorClause, vendorExpr } from '@/lib/dashboard/product-sql';
import type { Vendor } from '@/lib/dashboard/vendor';
import { isWorkPulseSurface } from '@/lib/pulse/work-surfaces';
import { personDepartmentsSql } from '@/lib/pulse/department-members';
import { removedByAdminSql } from '@/lib/pulse/removed-people';

/** Fewer judged tasks than this say too little to call somebody's work administrative. */
export const MIN_JUDGED_TO_NAME = 5;

export interface AdminOnlyPerson {
  userId: string;
  name: string;
  department: string | null;
  product: 'claude' | 'openai' | 'both';
  /** Judged tasks in the window and view. */
  tasks: number;
}

export async function readAdminOnlyPeople(opts: {
  start: number; end: number; vendor: Vendor; department?: string | null;
}): Promise<{ adminOnly: AdminOnlyPerson[]; tooLittle: number; elsewhere: number }> {
  const { start, end, vendor, department } = opts;
  const client = await getTypedClient();
  const v = sql.raw(vendorExpr('cm.'));
  const rows = await rawAll<{
    user_id: string; claude: boolean; openai: boolean; n: number | string; deep: boolean; name: string | null; email: string | null; department: string | null;
  }>(client, sql`
    WITH act AS (
      SELECT DISTINCT cm.user_id, ${v} AS vendor
      FROM cowork_messages cm
      WHERE cm.user_id IS NOT NULL AND cm.occurred_at >= ${start} AND cm.occurred_at < ${end}
        AND ${isWorkPulseSurface(sql`cm.surface`, true)} AND ${sql.raw(vendorClause(vendor, 'cm.'))}
    ),
    judged AS (
      SELECT cm.user_id, ${v} AS vendor, COUNT(*) AS n, COUNT(*) FILTER (WHERE pc.tier >= 2) AS deep
      FROM pulse_classifications pc ${PC_MESSAGE}
      WHERE pc.classifier_status = 'classified' AND cm.occurred_at >= ${start} AND cm.occurred_at < ${end}
      GROUP BY 1, 2
    ),
    -- One row a person, for those with a product in this view they did no such work in.
    short AS (
      SELECT act.user_id, BOOL_OR(act.vendor = 'claude') AS claude, BOOL_OR(act.vendor = 'openai') AS openai, COALESCE(SUM(j.n), 0) AS n
      FROM act LEFT JOIN judged j ON j.user_id = act.user_id AND j.vendor = act.vendor
      GROUP BY act.user_id HAVING BOOL_OR(COALESCE(j.deep, 0) = 0)
    )
    SELECT s.user_id, s.claude, s.openai, s.n, u.display_name AS name, u.email, pd.department,
           (EXISTS (SELECT 1 FROM judged j WHERE j.user_id = s.user_id AND j.deep > 0)
            OR EXISTS (
              SELECT 1 FROM code_session_classifications csc JOIN code_session_stats css ON css.session_id = csc.session_id
              WHERE css.user_id = s.user_id AND csc.status = 'classified' AND csc.tier >= 2
                AND css.last_at >= ${start} AND css.first_at < ${end})) AS deep
    FROM short s
    JOIN users u ON u.id = s.user_id AND NOT ${removedByAdminSql()}
    LEFT JOIN (${personDepartmentsSql()}) pd ON pd.id = s.user_id
    ${department ? sql`WHERE pd.department = ${department}` : sql``}
  `);
  const shallow = rows.filter(r => !r.deep);
  const adminOnly = shallow.filter(r => Number(r.n) >= MIN_JUDGED_TO_NAME).map(r => ({
    userId: r.user_id,
    name: r.name || r.email || r.user_id,
    department: r.department,
    product: r.claude && r.openai ? 'both' as const : r.openai ? 'openai' as const : 'claude' as const,
    tasks: Number(r.n),
  })).sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  return { adminOnly, tooLittle: shallow.length - adminOnly.length, elsewhere: rows.length - shallow.length };
}

/**
 * A department's people with at least one judged task in the window and view, each in exactly one
 * part, so the parts always add up to `active`:
 *  - deep: top-two-tier work in this view; for everyone else, by the rules above,
 *  - deactivated, elsewhere (such work in another product), tooLittle (one to four judged tasks) or adminOnly.
 */
export async function splitJudgedPeople(opts: {
  start: number; end: number; vendor: Vendor; userIds: string[];
}): Promise<{ active: number; deep: number; adminOnly: number; tooLittle: number; elsewhere: number; deactivated: number }> {
  const { start, end, vendor, userIds } = opts;
  const inView = sql.raw(vendorClause(vendor, 'cm.'));
  const rows = await rawAll<{ n: number | string; deep: boolean; elsewhere: boolean; gone: boolean }>(await getTypedClient(), sql`
    SELECT j.n, j.deep, ${removedByAdminSql()} AS gone,
           j.deep_any OR EXISTS (
             SELECT 1 FROM code_session_classifications csc JOIN code_session_stats css ON css.session_id = csc.session_id
             WHERE css.user_id = j.user_id AND csc.status = 'classified' AND csc.tier >= 2
               AND css.last_at >= ${start} AND css.first_at < ${end}) AS elsewhere
    FROM (
      SELECT cm.user_id, COUNT(*) FILTER (WHERE ${inView}) AS n,
             BOOL_OR(pc.tier >= 2 AND ${inView}) AS deep, BOOL_OR(pc.tier >= 2) AS deep_any
      FROM pulse_classifications pc ${PC_MESSAGE}
      WHERE cm.user_id = ANY(${sql.param(userIds)}::text[]) AND pc.classifier_status = 'classified'
        AND cm.occurred_at >= ${start} AND cm.occurred_at < ${end}
      GROUP BY cm.user_id
    ) j LEFT JOIN users u ON u.id = j.user_id
    WHERE j.n > 0
  `);
  const out = { active: rows.length, deep: 0, adminOnly: 0, tooLittle: 0, elsewhere: 0, deactivated: 0 };
  for (const r of rows) {
    out[r.deep ? 'deep' : r.gone ? 'deactivated' : r.elsewhere ? 'elsewhere' : Number(r.n) < MIN_JUDGED_TO_NAME ? 'tooLittle' : 'adminOnly']++;
  }
  return out;
}
