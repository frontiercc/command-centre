// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Pull requests Claude helped write, for the tracked repositories: organisation figures, no person
// or repository named, for whoever may see the Developer Pulse overview.
import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession, canAccessOrgOverview } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { errorResponse } from '@/lib/api/errors';
import { getPrAssistSummary } from '@/lib/pulse/code/github-prs';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (!grantPage(session, ['code.overview']) || !canAccessOrgOverview(session.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    return NextResponse.json({ summary: await getPrAssistSummary() });
  } catch (err) {
    return errorResponse('pulse/code/github/prs', err);
  }
}
