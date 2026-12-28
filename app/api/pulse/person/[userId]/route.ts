// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Only 2
// simple selects (RBAC dept-scope check) through the query builder, so no
// rawAll is needed.
import { NextRequest, NextResponse } from 'next/server';
import { NO_DEPARTMENT_MESSAGE } from '@/lib/auth/no-department';
import { eq } from 'drizzle-orm';
import { getAdminSession, isDeptScoped, canAccessCoworkPulse, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { canViewSpendReview } from '@/lib/finance/spend-review-access';
import { ownUserId } from '@/lib/auth/own-user';
import { grantPage } from '@/lib/auth/nav-access';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getPerson360, type Person360 } from '@/lib/pulse/person';
import { readHumanTime } from '@/lib/pulse/human-time-summary';
import { getAllConfig } from '@/lib/config';

export const dynamic = 'force-dynamic';

/** Every spend figure on the page, taken out: the 7-day total, the Developer Pulse figure and the weekly history. */
function withoutSpend(data: Person360) {
  return {
    ...data,
    combinedSpend: null,
    code: data.code && { ...data.code, spendUsd: null },
    weekly: { ...data.weekly, codeSpend: [] },
  };
}

/**
 * RBAC gate copied from /api/pulse/me (the canonical "view another user's
 * Pulse data" check): admin/manager can view anyone; dept-scoped roles
 * (cowork/pulse/code) may only view users in their own department; other
 * roles are forbidden. Person 360 spans both Cowork and Developer Pulse data, so
 * canAccessCoworkPulse is used as the base gate (widest of the two surface
 * gates — canAccessCodePulse allows the same admin/manager/viewer roles).
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // Person 360 belongs to Users. A viewer has never had Users, and reaches it from Departments.
  const hasPage = session.access?.base === 'viewer' || (!session.access && session.role === 'viewer')
    ? grantPage(session, ['pulse.users', 'pulse.dept'])
    : grantPage(session, ['pulse.users']);
  if (!hasPage || !canAccessCoworkPulse(session.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const userId = decodeURIComponent((await params).userId);

  if (isDeptScoped(session.role)) {
    if (!session.department) {
      return NextResponse.json(
        { error: 'no_department', message: NO_DEPARTMENT_MESSAGE },
        { status: 422 }
      );
    }
    const client = await getTypedClient();
    const targetAdminRows = await client
      .select({ department: schema.adminUsers.department })
      .from(schema.adminUsers)
      .where(eq(schema.adminUsers.linked_cowork_user_id, userId))
      .limit(1);
    const targetUserRows = await client
      .select({ department: schema.users.department })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    const targetDept = targetAdminRows[0]?.department ?? targetUserRows[0]?.department ?? null;
    if (targetDept !== session.department) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
  }

  try {
    const data = await getPerson360(userId);
    // Person-level human time and spend: admins and managers for anyone,
    // everyone else only on their own page (a colleague's page carries neither,
    // and says the spend is hidden). "Own" = the linked account, else the same email.
    let seesPerson = canAccessPulseAdmin(session.role);
    if (!seesPerson) seesPerson = (await ownUserId(session)) === userId;
    const humanTime = seesPerson
      ? { cowork: await readHumanTime('cowork', [userId]), code: await readHumanTime('code', [userId]) }
      : null;
    // Who may open this person's Spend Review (lib/finance/spend-review-access.ts), which lives
    // under FinOps and is hidden with it.
    const canSeeSpendReview = (await getAllConfig()).chargebackEnabled === true && await canViewSpendReview(session, userId);
    const shown = seesPerson ? data : withoutSpend(data);
    return NextResponse.json({ ...shown, spendHidden: !seesPerson, humanTime, canSeeSpendReview });
  } catch (err) {
    console.error('[Person360] Failed to load Person 360 for', userId, err);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
