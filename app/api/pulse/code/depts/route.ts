// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Follows the
// standard pattern (lib/pulse/code/dept.ts): getTypedClient()
// + rawAll() for the "latest row per scope" MAX(id) derived-
// table join — clearer as raw SQL than the query builder here, matching
// dept.ts's exact convention (`NULLS LAST` is native SQL on Postgres).
// `cm.spend_usd` (numeric) and the correlated COUNT(*) member_count (bigint on
// pg) are Number()-coerced (Postgres returns bigint and numeric as strings). `cm.computed_at` is bigint; a raw
// query (unlike the query-builder's own bigint({mode:'number'}) codec) returns
// it as a STRING from node-postgres, so it is coerced too (mirrors lib/pulse/
// trends.ts's rawAll reads).
import { NextRequest, NextResponse } from 'next/server';
import { NO_DEPARTMENT_MESSAGE } from '@/lib/auth/no-department';
import { visibleVendor, visibleOpenAi } from '@/lib/sources/openai-visibility';
import { sql } from 'drizzle-orm';
import { getAdminSession, canAccessCodePulse, canAccessPulseAdmin, isDeptScoped } from '@/lib/auth/admin-auth';
import { rawAll } from '@/lib/db/raw';
import { grantPage } from '@/lib/auth/nav-access';
import { getTypedClient } from '@/lib/db/client';
import { personDepartmentsSql } from '@/lib/pulse/department-members';
import { withoutTokens } from '@/lib/pulse/code/without-tokens';
import { hasCodexData, pickCodeMetricsSource } from '@/lib/pulse/code/vendor-view';

export const dynamic = 'force-dynamic';

interface RawDeptRow {
  department: string;
  spend_usd: string | number | null;
  autonomy_ratio: number | null;
  cache_hit_ratio: number | null;
  session_count: number;
  repo_count: number;
  commit_count: number;
  skill_leverage: number | null;
  input_tokens: number;
  output_tokens: number;
  computed_at: string | number;
  member_count: string | number;
}

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['code.dept']) || !canAccessCodePulse(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (isDeptScoped(session.role) && !session.department) {
    return NextResponse.json(
      { error: 'no_department', message: NO_DEPARTMENT_MESSAGE },
      { status: 422 }
    );
  }

  // Contributor roles (code, pulse) see only their own department
  const deptFilter = isDeptScoped(session.role) ? (session.department ?? null) : null;

  const client = await getTypedClient();

  // Developer Pulse's All / Claude / Codex switch.
  const vendor = await visibleVendor(request.nextUrl.searchParams.get('vendor'));
  const codexPresent = await visibleOpenAi(hasCodexData());

  // Latest function-scope code_metrics row per department + member counts
  const { table, only } = await pickCodeMetricsSource(vendor, codexPresent);
  // A department nobody counts in any more keeps its last row, so it is left out by its people.
  const rawRows = await rawAll<RawDeptRow>(client, sql`
     SELECT cm.scope_id AS department,
            cm.spend_usd, cm.autonomy_ratio, cm.cache_hit_ratio,
            cm.session_count, cm.repo_count, cm.commit_count, cm.skill_leverage,
            cm.input_tokens, cm.output_tokens, cm.computed_at,
            people.member_count
     FROM ${table} cm
     JOIN (
       SELECT scope_id, MAX(id) AS max_id
       FROM ${table} WHERE scope_type = 'function' AND granularity = 'rolling' ${only}
       GROUP BY scope_id
     ) latest ON latest.max_id = cm.id
     JOIN (SELECT pd.department, COUNT(*) AS member_count FROM (${personDepartmentsSql()}) pd GROUP BY pd.department) people ON people.department = cm.scope_id
     WHERE cm.scope_type = 'function' AND cm.granularity = 'rolling'
       ${deptFilter ? sql`AND cm.scope_id = ${deptFilter}` : sql``}
     ORDER BY cm.spend_usd DESC NULLS LAST
  `);

  // The list is used to pick a department. Its spend goes to admins and managers only: a department
  // where one or two people spent would show what one of them did. The page applies that rule itself.
  const seesSpend = canAccessPulseAdmin(session.role);
  const depts = rawRows.map(r => ({
    department: r.department,
    spend_usd: seesSpend && r.spend_usd !== null && r.spend_usd !== undefined ? Number(r.spend_usd) : null,
    autonomy_ratio: r.autonomy_ratio,
    cache_hit_ratio: r.cache_hit_ratio,
    session_count: Number(r.session_count),
    repo_count: Number(r.repo_count),
    commit_count: Number(r.commit_count),
    skill_leverage: r.skill_leverage,
    input_tokens: Number(r.input_tokens),
    output_tokens: Number(r.output_tokens),
    computed_at: Number(r.computed_at),
    member_count: Number(r.member_count),
  }));

  // Nor its tokens or cache ratio, which give the spend away.
  if (!seesSpend) {
    depts.sort((a, b) => a.department.localeCompare(b.department));
    for (const d of depts) withoutTokens(d).cache_hit_ratio = null;
  }

  return NextResponse.json({ depts, vendor, codexPresent });
}
