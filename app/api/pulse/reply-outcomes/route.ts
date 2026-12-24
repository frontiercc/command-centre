// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Did the AI's answers work first time (lib/pulse/reply-outcomes-summary.ts), for one surface and, with
// ?vendor=all|claude|openai (the page's switch; default all), one platform or every platform.
//   ?surface=code|cowork&scope=org   organisation figures, for whoever may see the overview
//   ?surface=code|cowork&scope=me    one person's figures and missed answers: their own, or with
//                                    ?userId= the same people the My Pulse pages may open
// Prompt text in the missed answers goes to the person themselves and to whoever may read it in
// the Audit Log (promptTextVisibleFor), and those reads are access-logged.
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getAdminSession, canAccessOrgOverview, isDeptScoped } from '@/lib/auth/admin-auth';
import { grantPage, personPage } from '@/lib/auth/nav-access';
import { logPromptRead, promptTextVisibleFor } from '@/lib/auth/content-access';
import { ownUserId } from '@/lib/auth/own-user';
import { getConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { errorResponse } from '@/lib/api/errors';
import { getPersonMisses, getReplyOutcomes, type OutcomeVendor } from '@/lib/pulse/reply-outcomes-summary';
import { visibleVendor } from '@/lib/sources/openai-visibility';

export const dynamic = 'force-dynamic';

const WINDOW_S = 30 * 86_400;

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const surface = params.get('surface');
  const scope = params.get('scope') ?? 'org';
  if ((surface !== 'code' && surface !== 'cowork') || (scope !== 'org' && scope !== 'me')) {
    return NextResponse.json({ error: 'surface must be code or cowork, scope org or me' }, { status: 400 });
  }
  const asked = params.get('userId');
  const mine = await ownUserId(session);
  const own = !asked || asked === mine;
  // The organisation's panel is on the Overview, a person's on their own page and Users.
  const hasPage = scope === 'org'
    ? (surface === 'code' ? grantPage(session, ['code.overview']) : grantPage(session, ['pulse.overview']))
    : (surface === 'code' ? personPage(session, own, 'code.me', 'code.users') : personPage(session, own, 'pulse.me', 'pulse.users'));
  if (!hasPage) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  if (scope === 'org' && !canAccessOrgOverview(session.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    if ((await getConfigValue('replyOutcomesEnabled')) === 'false') return NextResponse.json({ enabled: false });
    const sinceS = Math.floor(Date.now() / 1000) - WINDOW_S;
    // An admin who hid ChatGPT and Codex gets Claude's alone, as on every other page.
    const vendor = (await visibleVendor(params.get('vendor'))) as OutcomeVendor;
    // The All view also carries each platform's own figures, so the panel can show the split.
    const split = async (userIds?: string[]) => vendor === 'all'
      ? { claude: await getReplyOutcomes({ surface, sinceS, userIds, vendor: 'claude' }), openai: await getReplyOutcomes({ surface, sinceS, userIds, vendor: 'openai' }) }
      : null;
    if (scope === 'org') {
      return NextResponse.json({ enabled: true, outcomes: await getReplyOutcomes({ surface, sinceS, vendor }), byPlatform: await split() });
    }

    const client = await getTypedClient();
    const au = schema.adminUsers;
    const u = schema.users;
    let userId = mine;
    if (asked && asked !== mine) {
      if (session.role === 'admin' || session.role === 'manager') {
        userId = asked;
      } else if (isDeptScoped(session.role) && session.department) {
        // Same rule as the My Pulse pages: the sign-in account's department, else the person's own record's.
        const target = await client.select({ department: au.department }).from(au).where(eq(au.linked_cowork_user_id, asked)).limit(1);
        const own = target[0] ? [] : await client.select({ department: u.department }).from(u).where(eq(u.id, asked)).limit(1);
        if ((target[0]?.department ?? own[0]?.department ?? null) !== session.department) {
          return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
        }
        userId = asked;
      } else {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
      }
    }
    if (!userId) return NextResponse.json({ enabled: true, outcomes: null, misses: [] });

    const outcomes = await getReplyOutcomes({ surface, sinceS, userIds: [userId], vendor });
    const misses = await getPersonMisses({ surface, sinceS, userIds: [userId], vendor });
    const visible = own ? new Set([userId]) : await promptTextVisibleFor(session, [userId]);
    // The note is drawn from the prompt, so it follows the prompt.
    const shown = misses.map(m => (visible.has(m.userId) ? m : { ...m, prompt: null, note: null }));
    if (!own && visible.size > 0 && shown.some(m => m.prompt || m.note)) await logPromptRead(request, session, 'pulse/reply-outcomes');
    return NextResponse.json({ enabled: true, outcomes, byPlatform: await split([userId]), misses: shown, promptsShown: own || visible.size > 0 });
  } catch (err) {
    return errorResponse('pulse/reply-outcomes', err);
  }
}
