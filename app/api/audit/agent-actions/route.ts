// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Audit Log's Agent actions tab (lib/agent-actions/search.ts): which AI agent ran which
// command, on which machine, and why. The Audit Log's own gate: admins see everyone, managers
// their own department, nobody else; every search is access-logged.
import { NextRequest, NextResponse } from 'next/server';
import { gateContentRead, scopedDepartment } from '@/lib/auth/content-access';
import { errorResponse } from '@/lib/api/errors';
import { agentActionsOn } from '@/lib/agent-actions/store';
import { MAX_WINDOW_S, searchAgentActions } from '@/lib/agent-actions/search';

export const dynamic = 'force-dynamic';

const MAX_FIELD = 200;

export async function GET(request: NextRequest) {
  const gate = await gateContentRead(request, 'audit/agent-actions');
  if ('response' in gate) return gate.response;
  const q = request.nextUrl.searchParams;
  const toS = Number(q.get('to') ?? Math.floor(Date.now() / 1000));
  const fromS = Number(q.get('from') ?? toS - 86_400);
  if (!Number.isFinite(fromS) || !Number.isFinite(toS) || Math.abs(fromS) > 1e11 || Math.abs(toS) > 1e11 || fromS >= toS) {
    return NextResponse.json({ error: 'The start time must be before the end time.' }, { status: 400 });
  }
  // An hour over: the page asks to the end of the last minute, and 31 days can hold a clock change.
  if (toS - fromS > MAX_WINDOW_S + 3600) {
    return NextResponse.json({ error: 'Search up to 31 days at a time.' }, { status: 400 });
  }
  const field = (k: string) => q.get(k)?.split('\u0000').join('').trim().slice(0, MAX_FIELD) || null;
  try {
    const found = await searchAgentActions({
      fromS: Math.floor(fromS), toS: Math.floor(toS), person: field('person'), machine: field('machine'), command: field('command'),
      tool: field('tool'), hideText: !gate.showText, problemsOnly: q.get('problems') === '1', department: scopedDepartment(gate.session),
    });
    return NextResponse.json({ recording: await agentActionsOn(), textWithheld: !gate.showText, ...found });
  } catch (err) {
    return errorResponse('audit/agent-actions', err);
  }
}
