// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessOrgOverview } from '@/lib/auth/admin-auth';
import { governanceView } from '@/lib/usecases/governance';
import { keptFigures } from '@/lib/kept-figures';
import { grantPage } from '@/lib/auth/nav-access';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const config = await getAllConfig();
  if (config.useCasesEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // Deliberately looser than sibling /api/use-cases/* routes (canAccessPulseAdmin,
  // admin|manager): this read-only rollup opens to viewer-role CIOs as well.
  if ((!grantPage(session, ['usecases.governance']) || !canAccessOrgOverview(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // Counted over a quarter of matched sessions, so kept a few minutes; an edited use case shows at once.
  const { key, build } = await governanceView(config);
  return NextResponse.json(await keptFigures(key, build));
}
