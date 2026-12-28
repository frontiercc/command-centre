// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { listOpenSuggestions } from '@/lib/usecases/suggestion-store';
import { judgingState } from '@/lib/usecases/judging-state';
import { openaiShown } from '@/lib/sources/openai-visibility';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const cfg = await getAllConfig();
  if (cfg.useCasesEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['usecases.overview']) || !canAccessPulseAdmin(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  // Process suggestions only: rows from the retired org-wide tool-combination
  // tray (department NULL, no canvas) stay in the table but are not shown.
  // Switching content analysis off hides the department rows too: filtered,
  // never deleted, so switching it back on restores them.
  if (cfg.useCasesSuggestUseContent !== 'true') return NextResponse.json([], { headers: { 'X-Content-Analysis': 'off' } });
  const rows = await listOpenSuggestions();
  // Cross-department process suggestions are department NULL with a
  // canvas; the retired tray's rows have no canvas and stay hidden.
  // The sessions-by-product line is left out while ChatGPT and Codex are hidden
  // and some of the sessions were there.
  const shown = await openaiShown();
  const noClaude = (await judgingState()) === 'no_claude';
  return NextResponse.json(rows
    .filter(r => r.department !== null || r.canvas !== null)
    .map(r => (shown || !(r.products?.chatgpt || r.products?.codex) ? r : { ...r, products: null })), noClaude ? { headers: { 'X-Content-Analysis': 'no_claude' } } : undefined);
}
