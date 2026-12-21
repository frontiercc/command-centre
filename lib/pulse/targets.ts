// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The targets an admin set, and the first-time answer counts read against them (lib/pulse/targets-core.ts). */
import { sql } from 'drizzle-orm';
import { getConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { getReplyOutcomes, type OutcomeVendor } from '@/lib/pulse/reply-outcomes-summary';
import { buildTargetRows, parseTargetPct, type TargetRow, type TargetSurface, type Targets } from '@/lib/pulse/targets-core';

export async function getTargets(surface: TargetSurface): Promise<Targets> {
  const deep = surface === 'cowork'
    ? parseTargetPct(await getConfigValue('targetDeptRealWorkPct'), 33)
    : parseTargetPct(await getConfigValue('targetCodeDeepPct'));
  return {
    deepPct: deep,
    hardlyUsedPct: parseTargetPct(await getConfigValue('targetHardlyUsedPct')),
    firstTimePct: (await getConfigValue('replyOutcomesEnabled')) === 'false' ? null : parseTargetPct(await getConfigValue('targetFirstTimePct')),
  };
}

/** The people in a department, resolved as everywhere else: the login account's first, then the monitored record's. */
export async function departmentUserIds(department: string): Promise<string[]> {
  const db = (await getTypedClient()) as unknown as { execute: (q: unknown) => Promise<{ rows: unknown[] }> };
  const rows = (await db.execute(sql`
    SELECT u.id FROM users u LEFT JOIN admin_users au ON au.linked_cowork_user_id = u.id
    WHERE COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) = ${department}
  `)).rows as Array<{ id: string }>;
  return rows.map(r => r.id);
}

/** First-time answers over the last 30 days, for a department or (no department) the organisation. */
export async function firstTimeCounts(surface: TargetSurface, department?: string, vendor: OutcomeVendor = 'all'): Promise<{ answers: number; firstTime: number; byPlatform: Array<{ name: string; answers: number; firstTime: number }> }> {
  const userIds = department ? await departmentUserIds(department) : undefined;
  const sinceS = Math.floor(Date.now() / 1000) - 30 * 86_400;
  const o = await getReplyOutcomes({ surface, sinceS, userIds, vendor });
  if (vendor !== 'all') return { answers: o.answers, firstTime: o.byOutcome.first_time, byPlatform: [] };
  const c = await getReplyOutcomes({ surface, sinceS, userIds, vendor: 'claude' });
  const oa = await getReplyOutcomes({ surface, sinceS, userIds, vendor: 'openai' });
  return {
    answers: o.answers, firstTime: o.byOutcome.first_time,
    byPlatform: [
      { name: surface === 'code' ? 'Claude Code' : 'Claude Cowork', answers: c.answers, firstTime: c.byOutcome.first_time },
      { name: surface === 'code' ? 'Codex' : 'ChatGPT', answers: oa.answers, firstTime: oa.byOutcome.first_time },
    ],
  };
}

/** The target rows for a team (by department) or, with none, the organisation, from Team coaching's figures. */
export async function targetRowsFor(
  surface: TargetSurface,
  figures: { org: { deepShare: number | null; hardlyUsedShare: number | null }; teams: Array<{ department: string; deepShare: number | null; hardlyUsedShare: number | null }> },
  department: string | null,
  /** The platforms the page covers: 'claude' when an admin has hidden ChatGPT and Codex. */
  vendor: OutcomeVendor = 'all',
): Promise<TargetRow[]> {
  const targets = await getTargets(surface);
  if (targets.deepPct === null && targets.hardlyUsedPct === null && targets.firstTimePct === null) return [];
  const f = department ? figures.teams.find(t => t.department === department) ?? null : figures.org;
  const ft = targets.firstTimePct === null ? null : await firstTimeCounts(surface, department ?? undefined, vendor);
  return buildTargetRows({
    surface, targets,
    deepShare: f?.deepShare ?? null,
    hardlyUsedShare: f?.hardlyUsedShare ?? null,
    firstTime: ft,
    firstTimeByPlatform: ft?.byPlatform,
  });
}
