// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { ownUserId } from '@/lib/auth/own-user';
import { grantPage } from '@/lib/auth/nav-access';
import { createUseCase, listUseCases } from '@/lib/usecases/queries';
import { keptFigures } from '@/lib/kept-figures';
import { getUseCaseSessions, getUseCaseSessionsThisWeek, getUseCasesWithHiddenActivity, noSessions } from '@/lib/usecases/platform-sessions';
import { shownLifecycle } from '@/lib/usecases/lifecycle';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { inRealSpelling } from '@/lib/usecases/departments';

export const dynamic = 'force-dynamic';

const VALID_ORIGINS = new Set(['planned', 'emergent', 'ideated']);
const VALID_STATUSES = new Set(['candidate', 'confirmed', 'archived']);

export async function GET(request: NextRequest) {
  if ((await getAllConfig()).useCasesEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['usecases.overview']) || !canAccessPulseAdmin(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const params = request.nextUrl.searchParams;
  const status = params.get('status') || undefined;
  const origin = params.get('origin') || undefined;

  const rows = await listUseCases({ status, origin });
  // Sessions per vendor over the last 13 completed weeks, for the register's
  // Claude / OpenAI column (lib/usecases/platform-sessions.ts).
  const shown = await openaiShown();
  // The same sessions per product (Claude Cowork, Claude Code, Claude Chat, ChatGPT, Codex), which the column shows.
  // Counted over a quarter of matched sessions, so kept a few minutes (lib/kept-figures.ts); the use cases themselves are read afresh.
  const [sessions, thisWeek, hidden] = await keptFigures(`use-case-sessions:${shown ? 'all' : 'claude'}`, () => {
    const nowS = Math.floor(Date.now() / 1000);
    return Promise.all([
      getUseCaseSessions(nowS, { openaiShown: shown }),
      // This week's sessions too: the lifecycle counts them, the 13 weeks do not.
      getUseCaseSessionsThisWeek(nowS, { openaiShown: shown }),
      // With ChatGPT and Codex hidden, which use cases had work there: the stage counts it, the figures don't.
      shown ? Promise.resolve(new Set<string>()) : getUseCasesWithHiddenActivity(nowS),
    ]);
  });
  const res = NextResponse.json(rows.map(uc => ({
    ...uc,
    // An archived use case is no longer tracked: no stage (null), not the stale one.
    lifecycle: shownLifecycle(uc),
    platformSessions: (sessions.get(uc.id) ?? noSessions(shown)).platforms,
    productSessions: (sessions.get(uc.id) ?? noSessions(shown)).products,
    sessionsThisWeek: thisWeek.get(uc.id) ?? 0,
    hiddenActivity: hidden.has(uc.id),
  })));

  // Surface the viewer's linked cowork user id via a response header (not the
  // JSON body — the body shape is a bare array and is asserted as such by
  // existing tests).
  const linkedUserId = await ownUserId(session);
  if (linkedUserId) res.headers.set('X-Linked-User-Id', linkedUserId);

  return res;
}

export async function POST(request: NextRequest) {
  if ((await getAllConfig()).useCasesEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['usecases.overview']) || !canAccessPulseAdmin(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body.title !== 'string' || body.title.trim() === '') {
    return NextResponse.json({ error: 'title is required' }, { status: 400 });
  }

  // Sessions are judged against a use case's description, so a use case
  // without one can never be recognised.
  if (typeof body.description !== 'string' || body.description.trim() === '') {
    return NextResponse.json({ error: 'description is required: it is what sessions are judged against' }, { status: 400 });
  }

  if ('origin' in body && !VALID_ORIGINS.has(body.origin)) {
    return NextResponse.json({ error: 'invalid origin' }, { status: 400 });
  }

  if ('status' in body && !VALID_STATUSES.has(body.status)) {
    return NextResponse.json({ error: 'invalid status' }, { status: 400 });
  }

  const created = await createUseCase({
    title: body.title,
    description: body.description ?? null,
    ownerUserId: body.ownerUserId ?? null,
    departments: await inRealSpelling(body.departments),
    surfaces: body.surfaces ?? [],
    keywords: body.keywords ?? [],
    skills: body.skills ?? [],
    connectors: body.connectors ?? [],
    taskTypes: body.taskTypes ?? [],
    // Guided intake default: planned origin, confirmed status. Extract/ideate
    // routes (later slices) override these to 'ideated'/'emergent' + 'candidate'.
    origin: body.origin ?? 'planned',
    status: body.status ?? 'confirmed',
    captureMethod: body.captureMethod ?? 'guided',
    sourceExcerpt: body.sourceExcerpt ?? null,
    createdBy: session.userId,
  });

  return NextResponse.json(created, { status: 201 });
}
