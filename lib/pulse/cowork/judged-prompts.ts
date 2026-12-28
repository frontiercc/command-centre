// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The judged prompts Work Pulse So What and Team coaching both read, always added up by the
 * database, so the two pages count the same prompts and neither loads them one by one.
 */
import { PC_MESSAGE } from '@/lib/pulse/classification-message';
import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { loginJoinSql } from '@/lib/pulse/department-members';
import { rawAll } from '@/lib/db/raw';
import { MECHANISM_TASK_TYPES } from '@/lib/finance/model-efficiency';
import { vendorClause } from '@/lib/dashboard/product-sql';
import { isWorkPulseSurface } from '@/lib/pulse/work-surfaces';
import type { Vendor } from '@/lib/dashboard/vendor';

export const NO_DEPARTMENT = 'No department';
/** More than this share of the work in the top two tiers is mostly meaningful work. */
export const CHAMPION_SHARE = 0.5;

const n = (v: unknown) => Number(v ?? 0);

/** A person's department: the login account's first, then the monitored record's. */
export function departmentSql(): SQL {
  return sql`COALESCE(NULLIF(au.department, ''), NULLIF(u.department, ''))`;
}

/**
 * The judged prompts in [since, until), on every platform the vendor covers: the FROM and WHERE of
 * every read here, with `pc`, `cm`, `u` and `au`. The database adds them up; the prompts themselves
 * never reach the Hub, which on a big organisation would be millions of rows a page.
 */
export function judgedPrompts(vendor: Vendor, since: number, until = Number.MAX_SAFE_INTEGER): SQL {
  return sql`
    FROM pulse_classifications pc
    ${PC_MESSAGE}
    LEFT JOIN users u ON u.id = pc.user_id
    ${loginJoinSql(sql`pc.user_id`)}
    WHERE pc.classifier_status = 'classified'
      AND ${isWorkPulseSurface(sql`cm.surface`, true)} AND ${sql.raw(vendorClause(vendor, 'cm.'))}
      AND cm.occurred_at >= ${since} AND cm.occurred_at < ${until}`;
}

/** Labels that say how a session ran, not what the work was. */
export const notMechanism = (): SQL => sql`pc.task_type NOT IN (${sql.join([...MECHANISM_TASK_TYPES].map(t => sql`${t}`), sql`, `)})`;

/** A session's kind of work (the one most of its prompts were), the teams that did that work in it, and whether it was meaningful work. */
export interface SessionKind { departments: string[]; taskType: string; deep: boolean }

/** Each session's kind of work over the window, by session: all of them, or only `sessionIds`. A tie goes to the first label by name. */
export async function readSessionKinds(vendor: Vendor, since: number, until?: number, sessionIds?: string[]): Promise<Map<string, SessionKind>> {
  if (sessionIds?.length === 0) return new Map();
  const client = await getTypedClient();
  const rows = await rawAll<{ session_id: string; tops: Array<{ kind: string; departments: string[] }>; prompts: number | string; deep: number | string }>(client, sql`
    WITH p AS (
      SELECT cm.session_id, pc.task_type, pc.tier, COALESCE(${departmentSql()}, ${NO_DEPARTMENT}) AS department
      ${judgedPrompts(vendor, since, until)}
        AND cm.session_id <> '' AND ${notMechanism()}
        ${sessionIds ? sql`AND cm.session_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(sessionIds)}::jsonb))` : sql``}
    ), k AS (
      SELECT session_id, task_type, COUNT(*) AS prompts, COUNT(*) FILTER (WHERE tier >= 2) AS deep,
             array_agg(DISTINCT department) AS departments, MAX(COUNT(*)) OVER (PARTITION BY session_id) AS most
      FROM p GROUP BY session_id, task_type
    )
    SELECT session_id, SUM(prompts) AS prompts, SUM(deep) AS deep,
           jsonb_agg(jsonb_build_object('kind', task_type, 'departments', departments)) FILTER (WHERE prompts = most) AS tops
    FROM k GROUP BY session_id
  `);
  return new Map(rows.map(r => {
    const top = [...r.tops].sort((a, b) => a.kind.localeCompare(b.kind))[0];
    return [r.session_id, { departments: top.departments, taskType: top.kind, deep: n(r.deep) / n(r.prompts) > CHAMPION_SHARE }];
  }));
}
