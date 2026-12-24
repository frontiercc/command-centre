// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The board pack's figures (app/pulse/board-pack), all for one scope: the organisation for an admin,
// their own department for a manager. The headline targets, whether the AI's answers worked first
// time and the pull requests AI helped write; then, for each team the caller may coach, the targets
// an admin set and the figures Team coaching actions aimed at, with whether they moved.
// Built from the same figures and plans as Team coaching (lib/pulse/*/team-coaching.ts). No person
// is named: an action's own text (which can name the people involved) and who marked it done are
// left out; only the figure it aimed at is shown. Admin and manager, scoped as Team coaching is.
import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { logAccess } from '@/lib/audit/log';
import { errorResponse } from '@/lib/api/errors';
import { keptFigures } from '@/lib/kept-figures';
import { mapLimit } from '@/lib/util/map-limit';
import { visibleVendor } from '@/lib/sources/openai-visibility';
import { coachingScope } from '@/lib/pulse/coaching-scope';
import { listDoneActions } from '@/lib/pulse/coaching-store';
import type { PlanAction } from '@/lib/pulse/coaching-core';
import { getCoworkCoachingFigures } from '@/lib/pulse/cowork/coaching-figures';
import { buildCoworkCoachingPlan } from '@/lib/pulse/cowork/team-coaching';
import { getCoachingFigures } from '@/lib/pulse/code/coaching-figures';
import { buildCoachingPlan } from '@/lib/pulse/code/team-coaching';
import { getConfigValue } from '@/lib/config';
import { departmentUserIds, targetRowsFor } from '@/lib/pulse/targets';
import type { TargetRow } from '@/lib/pulse/targets-core';
import { getPrAssistSummary } from '@/lib/pulse/code/github-prs';
import { getReplyOutcomes, type OutcomeVendor, type ReplyOutcomes } from '@/lib/pulse/reply-outcomes-summary';

export const dynamic = 'force-dynamic';

interface Tried { measure: string | null; before: number | null; now: number | null; result: string | null; doneAt: number }
interface TeamPack { department: string; targets: TargetRow[]; tried: Tried[] }

function tried(actions: PlanAction[]): Tried[] {
  return actions
    .filter(a => a.done)
    .filter(a => a.done!.measure)
    .map(a => ({ measure: a.done!.measure, before: a.done!.before, now: a.done!.now, result: a.done!.result, doneAt: a.done!.at }))
    .sort((x, y) => y.doneAt - x.doneAt);
}

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const log = (outcome: 'success' | 'denied', detail?: string) => logAccess({
    actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined,
    resource: 'pulse/board-pack', action: 'READ', outcome, detail,
  });
  if (!grantPage(session, ['boardpack']) || !canAccessPulseAdmin(session.role)) {
    await log('denied');
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  try {
    const nowS = Math.floor(Date.now() / 1000);
    // Claude's alone while ChatGPT and Codex are hidden.
    const vendor = await visibleVendor(null);
    const cowork = await keptFigures(`coaching-figures:${vendor}`, () => getCoworkCoachingFigures(vendor));
    const code = await keptFigures(`code-coaching-figures:${vendor}`, () => getCoachingFigures(vendor));

    // What the whole pack is about: the organisation (null) for an admin, a manager's own department.
    const scope = session.role === 'admin' ? null : session.department?.trim() || null;
    const people = scope ? await departmentUserIds(scope) : undefined;
    const outcomesOn = (await getConfigValue('replyOutcomesEnabled')) !== 'false';
    const headline = async (surface: 'cowork' | 'code') => {
      const sinceS = nowS - 30 * 86_400;
      const read = (v: OutcomeVendor): Promise<ReplyOutcomes> => getReplyOutcomes({ surface, sinceS, userIds: people, vendor: v });
      return {
        targets: await targetRowsFor(surface, surface === 'cowork' ? cowork : code, scope, vendor),
        outcomes: outcomesOn ? await read(vendor) : null,
        byPlatform: outcomesOn && vendor === 'all' ? { claude: await read('claude'), openai: await read('openai') } : null,
      };
    };

    const pack = async (surface: 'cowork' | 'code'): Promise<TeamPack[] | { error: string }> => {
      const f = surface === 'cowork' ? cowork : code;
      const all = f.teams.map(t => t.department).sort((a, b) => a.localeCompare(b));
      const scope = coachingScope(session, all, null);
      if ('error' in scope) return { error: scope.error };
      // A few teams at a time: every team at once would take all the hub's database connections.
      return mapLimit(scope.teams, 3, async (department): Promise<TeamPack> => {
        const done = await listDoneActions(surface, department);
        const plan = surface === 'cowork'
          ? buildCoworkCoachingPlan(department, cowork, done, nowS)
          : buildCoachingPlan(department, code, done, nowS);
        return {
          department,
          targets: await targetRowsFor(surface, f, department, vendor),
          tried: plan ? tried([...plan.actions, ...plan.pastActions] as PlanAction[]) : [],
        };
      });
    };
    const [coworkTeams, codeTeams] = [await pack('cowork'), await pack('code')];
    if ('error' in coworkTeams && 'error' in codeTeams) {
      await log('denied', coworkTeams.error);
      return NextResponse.json({ error: coworkTeams.error }, { status: 403 });
    }
    await log('success');
    const [coworkHead, codeHead] = await Promise.all([headline('cowork'), headline('code')]);
    return NextResponse.json({
      cowork: 'error' in coworkTeams ? [] : coworkTeams,
      code: 'error' in codeTeams ? [] : codeTeams,
      // null: the organisation.
      scope,
      headline: { cowork: coworkHead, code: codeHead },
      prs: await getPrAssistSummary(nowS, scope ?? undefined),
    });
  } catch (err) {
    return errorResponse('pulse/board-pack', err);
  }
}
