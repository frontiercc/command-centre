// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession, canAccessOrgOverview, canAccessPulseAdmin, isDeptScoped } from '@/lib/auth/admin-auth';
import { grantPage, personPage } from '@/lib/auth/nav-access';
import { ownUserId } from '@/lib/auth/own-user';
import { errorResponse } from '@/lib/api/errors';
import { visibleVendor } from '@/lib/sources/openai-visibility';
import { keptFigures } from '@/lib/kept-figures';
import { departmentUserIds } from '@/lib/pulse/targets';
import { buildWays, WAYS_ROWS, type WaysOfWorking } from '@/lib/pulse/code/ways';

export const dynamic = 'force-dynamic';

const refuse = () => NextResponse.json({ error: 'Forbidden' }, { status: 403 });

/**
 * Subagents and spec-driven work for the Developer Pulse pages: ?dept= for a department, ?userId=
 * for a person, ?scope=org for the organisation, else the caller's own. The same access as the page
 * each is on. A colleague's spend, and the folder names of other people's features, go to admins
 * and managers only. Spend by subagent does too, whatever the scope: one person may be its only user.
 */
export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const dept = params.get('dept');
  const asked = params.get('userId');
  try {
    if (params.get('scope') === 'org') {
      if (!grantPage(session, ['code.overview']) || !canAccessOrgOverview(session.role)) return refuse();
      const vendor = await visibleVendor(params.get('vendor'));
      const ways = await keptFigures(`code-ways:${vendor}`, () => buildWays({ vendor }));
      return NextResponse.json(listed(canAccessPulseAdmin(session.role) ? ways : hideSpend(ways)));
    }
    if (dept) {
      if (!grantPage(session, ['code.dept'])) return refuse();
      if (isDeptScoped(session.role) && session.department !== dept) return refuse();
      const vendor = await visibleVendor(params.get('vendor'));
      const ways = await keptFigures(`code-ways-dept:${dept}\u0000${vendor}`, async () => buildWays({ vendor, userIds: await departmentUserIds(dept) }));
      return NextResponse.json(listed(canAccessPulseAdmin(session.role) ? ways : hideSpend(hideNames(ways))));
    }
    const mine = await ownUserId(session);
    const own = !asked || asked === mine;
    if (!personPage(session, own, 'code.me', 'code.users')) return refuse();
    const userId = own ? mine : asked;
    if (!own && isDeptScoped(session.role)) {
      if (!session.department || !(await departmentUserIds(session.department)).includes(userId!)) return refuse();
    }
    const vendor = await visibleVendor(params.get('vendor'));
    const ways = await buildWays({ vendor, userIds: userId ? [userId] : [] });
    return NextResponse.json(listed(own || canAccessPulseAdmin(session.role) ? ways : hideSpend(hideNames(ways))));
  } catch (err) {
    return errorResponse('pulse/code/ways', err, { message: "Couldn't load these figures." });
  }
}

function hideNames(w: WaysOfWorking): WaysOfWorking {
  return { ...w, specs: { ...w.specs, list: [], namesHidden: w.specs.list.length > 0 } };
}

/** No spend, and most used first: the order they came in was the order of spend. */
function hideSpend(w: WaysOfWorking): WaysOfWorking {
  if (!w.subagents) return w;
  const rows = w.subagents.rows.map(r => ({ ...r, spendUsd: null })).sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
  return { ...w, subagents: { ...w.subagents, spendUsd: null, shareOfSpend: null, rows } };
}

/** The rows a panel lists. */
function listed(w: WaysOfWorking): WaysOfWorking {
  return !w.subagents ? w : { ...w, subagents: { ...w.subagents, rows: w.subagents.rows.slice(0, WAYS_ROWS) } };
}
