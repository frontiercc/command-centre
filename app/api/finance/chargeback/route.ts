// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { logAccess } from '@/lib/audit/log';
import { finopsMonths, wholeMonths } from '@/lib/finance/months';
import { currentPeriod } from '@/lib/finance/period';
import { keptFigures } from '@/lib/kept-figures';
import { buildChargebackView } from '@/lib/finance/chargeback-view';
import { listedPeople } from '@/lib/finance/enterprise-cost';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const config = await getAllConfig();
  if (config.chargebackEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['finops.overview']) || !canAccessPulseAdmin(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const period = request.nextUrl.searchParams.get('period') || currentPeriod(Math.floor(Date.now() / 1000));
  if (!/^\d{4}-\d{2}$/.test(period)) {
    return NextResponse.json({ error: 'Invalid period (expected YYYY-MM)' }, { status: 400 });
  }

  await logAccess({
    actorId: session.userId!,
    actorEmail: session.email!,
    actorIp: request.headers.get('x-forwarded-for') || undefined,
    resource: 'finance/chargeback',
    action: 'READ',
    outcome: 'success',
  });
  // The same for every viewer allowed in, so kept and refreshed in the background every few
  // minutes (lib/kept-figures.ts). A report with a side panel that failed is shown, never kept.
  const nowS = Math.floor(Date.now() / 1000);
  const [view, months, spendReviewMonths, excluded] = await Promise.all([
    keptFigures(`chargeback:${period}`, () => buildChargebackView(period), {
      keep: v => v.failed.length === 0,
      force: request.nextUrl.searchParams.get('fresh') === '1',
    }),
    finopsMonths(nowS),
    wholeMonths(nowS),
    loadExcludedEmails(),
  ]);
  // Someone excluded since the view was kept goes from the list at once.
  const cost = view.anthropicCost;
  const people = cost && listedPeople(cost.byPerson, excluded);
  const anthropicCost = cost && people ? { ...cost, byPerson: people.byPerson, peopleLeftOut: people.peopleLeftOut || cost.peopleLeftOut } : cost;
  return NextResponse.json({ ...view, anthropicCost, months, spendReviewMonths });
}
