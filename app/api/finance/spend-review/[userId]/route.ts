// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// FinOps → one person's Spend Review for a month. Admins and managers for anyone; each
// person for their own. Anthropic's limit and spend sit beside the current
// month only (the API reports the current period), and only when an Admin
// API key with read:spend_limits is saved.
import { NextRequest, NextResponse } from 'next/server';
import { getAllConfig } from '@/lib/config';
import { getAdminSession } from '@/lib/auth/admin-auth';
import { grantPage, sessionCan } from '@/lib/auth/nav-access';
import { logAccess } from '@/lib/audit/log';
import { promptTextVisibleFor } from '@/lib/auth/content-access';
import { errorResponse } from '@/lib/api/errors';
import { wholeMonths } from '@/lib/finance/months';
import { currentPeriod, monthBounds } from '@/lib/finance/period';
import { officeSpendByUser, summariseOfficeSpend } from '@/lib/finance/office-spend';
import { buildSpendReview, pageColleagues } from '@/lib/finance/spend-review';
import { canViewSpendReview } from '@/lib/finance/spend-review-access';
import { cached, FRESH_MS, PAST_MONTH_FRESH_MS } from '@/lib/finance/spend-review-cache';
import { getSpendLimits, indexByEmail, primaryRow, shareUsed, NEAR_LIMIT_SHARE } from '@/lib/anthropic/spend-limits';
import { getTierNames } from '@/lib/pulse/tier-config';
import { getCodeTierNames } from '@/lib/pulse/code/weekly-tiers';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  // Part of FinOps: hidden with it (finance pattern, 404 before auth).
  if ((await getAllConfig()).chargebackEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const userId = decodeURIComponent((await params).userId);
  const actorIp = request.headers.get('x-forwarded-for') || undefined;
  if (!(await canViewSpendReview(session, userId))) {
    await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp, resource: 'finance/spend-review', action: 'READ', outcome: 'denied', detail: userId });
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const nowS = Math.floor(Date.now() / 1000);
  const thisMonth = currentPeriod(nowS);
  const period = request.nextUrl.searchParams.get('period') || thisMonth;
  if (!/^\d{4}-\d{2}$/.test(period)) {
    return NextResponse.json({ error: 'Invalid period (expected YYYY-MM)' }, { status: 400 });
  }
  await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp, resource: 'finance/spend-review', action: 'READ', outcome: 'success', detail: `${userId} ${period}` });

  try {
    const isCurrent = period === thisMonth;
    // The review is the same whoever looks at it; only canSeePrompts below depends on the viewer.
    const refresh = request.nextUrl.searchParams.get('refresh') === '1';
    const built = await cached(`review:${userId}:${period}`, isCurrent ? FRESH_MS : PAST_MONTH_FRESH_MS,
      () => buildSpendReview(userId, period, nowS, refresh ? undefined : pageColleagues), { force: refresh });
    const review = built.value;
    const limits = await getSpendLimits();
    const { members, requests } = indexByEmail(limits);
    const email = review.email?.toLowerCase() ?? null;
    const member = email ? members.get(email) : undefined;
    const row = isCurrent ? primaryRow(member) : null;
    // Claude in Office: this person's estimated Office spend, separate from the
    // Cowork review above (it has no cost and is never compared or advised on).
    const { start, end } = monthBounds(period);
    // Off in Admin → Work Pulse "Show Claude in Office and Google": no panel, as on FinOps.
    const officeShown = (await getAllConfig()).claudeInOfficeShown !== 'false';
    // null: they used none this month. Left out of the answer: it could not be read.
    const office = officeShown ? await officeSpendByUser(start, end, userId).then(summariseOfficeSpend).catch(() => undefined) : null;
    return NextResponse.json({
      ...review,
      months: await wholeMonths(nowS),
      office,
      officeShown,
      isCurrentMonth: isCurrent,
      updatedAt: Math.floor(built.computedAt / 1000),
      anthropic: {
        status: limits.status,
        fetchedAt: limits.fetchedAt,
        matched: !!member,
        limit: row ? { ...row, shareUsed: shareUsed(row) } : null,
        pendingRequestAt: email ? requests.get(email)?.createdAt ?? null : null,
      },
      nearLimitShare: NEAR_LIMIT_SHARE,
      // The organisation's depth tier names, so the page names tiers as every other page does:
      // Cowork and ChatGPT work on the Work Pulse rubric, Code and Codex on the Code rubric.
      tierNames: { cowork: await getTierNames(), code: await getCodeTierNames() },
      // What the session click-through would answer (gateContentRead): the page itself, a
      // Manager's reach where the role was given the page, then the Audit Log rule: admins
      // for anyone, everyone else for their own department.
      canSeePrompts: grantPage(session, ['finops.spendreview']) && (await promptTextVisibleFor(session, [userId])).has(userId),
      canSeeIndex: sessionCan(session, 'finops.spendreview'),
    });
  } catch (err) {
    return errorResponse('api/finance/spend-review/[userId]', err, { message: 'Could not build the spend review.' });
  }
}
