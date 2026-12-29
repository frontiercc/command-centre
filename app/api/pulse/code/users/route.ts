// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Developer Pulse Users list. Built by lib/pulse/code/users-list.ts.
import { withoutTokens } from '@/lib/pulse/code/without-tokens';
import { unnamedToColleagues } from '@/lib/pulse/department-members';
import { getTypedClient } from '@/lib/db/client';
import { NextRequest, NextResponse } from 'next/server';
import { NO_DEPARTMENT_MESSAGE } from '@/lib/auth/no-department';
import { visibleVendor } from '@/lib/sources/openai-visibility';
import { getAdminSession, canAccessCodePulse, isDeptScoped, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { ownUserId } from '@/lib/auth/own-user';
import { keptFigures } from '@/lib/kept-figures';
import { buildCodeUsersList } from '@/lib/pulse/code/users-list';
import { grantPage } from '@/lib/auth/nav-access';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['code.users', 'code.dept']) || !canAccessCodePulse(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  if (isDeptScoped(session.role) && !session.department) {
    return NextResponse.json(
      { error: 'no_department', message: NO_DEPARTMENT_MESSAGE },
      { status: 422 }
    );
  }

  // Contributor roles (code, pulse) are always scoped to their own department
  const dept = isDeptScoped(session.role)
    ? (session.department ?? null)
    : request.nextUrl.searchParams.get('dept');

  // Developer Pulse's All / Claude / Codex switch.
  const vendor = await visibleVendor(request.nextUrl.searchParams.get('vendor'));

  // The list is the same for every viewer of this department and view, so it is kept and
  // refreshed in the background every few minutes (lib/kept-figures.ts); what each viewer may see
  // of it is decided below, on every request.
  const { rows, codexPresent } = await keptFigures(`code-users:${dept ?? ''}:${vendor}`, () => buildCodeUsersList(dept, vendor), {
    force: request.nextUrl.searchParams.get('fresh') === '1',
  });

  // Each person's spend: admins and managers see everyone's. Anyone else gets only their own, with
  // the list in name order, so neither a figure nor the order says what a colleague spent.
  if (!canAccessPulseAdmin(session.role)) {
    const me = await ownUserId(session);
    const unnamed = isDeptScoped(session.role) && dept ? await unnamedToColleagues(await getTypedClient(), dept, me) : new Set<string>();
    const hidden = rows
      .filter(r => !unnamed.has(r.user_id))
      .map(r => (r.user_id === me ? r : withoutTokens({ ...r, spend_usd: null, spend_hidden: true })))
      .sort((a, b) => (a.display_name ?? a.email ?? '').localeCompare(b.display_name ?? b.email ?? ''));
    return NextResponse.json({ users: hidden, vendor, codexPresent });
  }
  return NextResponse.json({ users: rows, vendor, codexPresent });
}
