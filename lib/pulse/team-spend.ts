// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A department's spend is for everyone who opens its page, but one person's spend is for them, admins
// and managers. When only one or two people spent, the total is near enough one person's, so it is
// held back from everyone else. It counts the people who spent, not the size of the department.
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import type { Vendor } from '@/lib/dashboard/vendor';
import { pickCodeMetricsSource } from '@/lib/pulse/code/vendor-view';
import { getCodeDeptMembers } from '@/lib/pulse/code/dept';
import { readPastDepartments } from '@/lib/pulse/past-departments';
import type { CodePeriodWork } from '@/lib/pulse/code/period-work';

export const MIN_PEOPLE_FOR_SPEND = 3;

/**
 * Whether a figure would show what one or two people spent. `people` counts those sure to be in the
 * figure: fewer than three accounting for a real sum also means whoever spent it is not known.
 */
export const showsOnePerson = (people: number, usd: number): boolean => usd > 0 && people < MIN_PEOPLE_FOR_SPEND;

/**
 * How many of these people a department's figure is sure to be made of. When they spent more than the
 * figure between them, somebody in the list is not in it (they joined since it was saved), so none count.
 */
const spendersIn = (spent: number[], figure: number): number =>
  spent.reduce((t, usd) => t + usd, 0) > figure * 1.000001 + 0.01 ? 0 : spent.length;

const WEEK = 7 * 86400;

const VIEWS: readonly Vendor[] = ['all', 'claude', 'openai'];

/** The views to count. With Codex beside Claude Code, one view's figure taken from another's gives the third. */
const viewsOf = (codexPresent: boolean) => (codexPresent ? VIEWS : VIEWS.slice(0, 1));

/**
 * Whether the 30-day department spend must be held back: in the view asked for, and split by product.
 * `figure` reads the department's own stored total for a view, the number the page would show.
 */
export async function rollingSpendHidden(
  dept: string,
  vendor: Vendor,
  codexPresent: boolean,
  figure: (view: Vendor) => Promise<number>,
): Promise<{ total: boolean; split: boolean }> {
  const small: Partial<Record<Vendor, boolean>> = {};
  for (const v of viewsOf(codexPresent)) {
    const members = await getCodeDeptMembers(dept, await pickCodeMetricsSource(v, codexPresent));
    const usd = await figure(v);
    small[v] = showsOnePerson(spendersIn(members.map(m => m.spend_usd ?? 0).filter(n => n > 0), usd), usd);
  }
  const split = !!small.claude || !!small.openai;
  return { total: !!small.all || (vendor !== 'all' && split), split };
}

/**
 * The stretches the week, month and quarter views split the weeks into, as weeks back from this one,
 * ends included: week shows 0 against 1, month 0-3 against 4-7, quarter 1-13 against 14-26. Every total
 * a view shows is made of whole stretches, so taking one view from another only ever gives whole
 * stretches too. A view is therefore safe when none of its own stretches is one or two people's.
 */
const STRETCHES: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 1], [2, 3], [4, 7], [8, 13], [14, 26]];

/**
 * The department's period figures, without spend where any stretch of the view would show what one or
 * two people spent. The weekly bars go too where any single week would. Each week counts the people who
 * were in the department then, never those who joined since.
 */
export async function withoutSmallTeamSpend(
  work: CodePeriodWork,
  dept: string,
  vendor: Vendor,
  codexPresent: boolean,
): Promise<Omit<CodePeriodWork, 'spendUsd'> & { spendUsd: CodePeriodWork['spendUsd'] | null }> {
  const client = await getTypedClient();
  const { priorStart, lastWeek } = work.window;
  const past = await readPastDepartments(client);
  const people = past.everIn(dept);
  let weekHidden = false;
  for (const v of vendor === 'all' ? viewsOf(false) : viewsOf(codexPresent)) {
    const { table, only } = await pickCodeMetricsSource(v, codexPresent);
    const rows = await rawAll<{ week: number | string; user_id: string | null; usd: number | string }>(client, sql`
      SELECT period_start AS week, CASE WHEN scope_type = 'user' THEN scope_id END AS user_id, spend_usd AS usd FROM ${table}
      WHERE granularity = 'week' AND spend_usd > 0 AND period_start >= ${priorStart} AND period_start <= ${lastWeek}
        AND ((scope_type = 'function' AND scope_id = ${dept})${people.length > 0 ? sql` OR (scope_type = 'user' AND scope_id IN (${sql.join(people.map(id => sql`${id}`), sql`, `)}))` : sql``}) ${only}`);
    const spentIn = new Map<number, { usd: number; people: string[] }>();
    for (const week of new Set(rows.map(r => Number(r.week)))) {
      const own = rows.filter(r => Number(r.week) === week);
      const usd = own.filter(r => r.user_id === null).reduce((t, r) => t + Number(r.usd), 0);
      const then = own.filter(r => r.user_id !== null && past.countsIn(r.user_id, dept, week + WEEK));
      // When what they spent adds up to the figure, they are who it is made of. Otherwise only those
      // on record as in the department since then can be counted.
      const addsUp = Math.abs(then.reduce((t, r) => t + Number(r.usd), 0) - usd) < 0.005;
      const sure = addsUp ? then : then.filter(r => past.surelyIn(r.user_id!, dept, week + WEEK));
      spentIn.set(week, { usd, people: spendersIn(sure.map(r => Number(r.usd)), usd) > 0 ? sure.map(r => r.user_id!) : [] });
    }
    const small = (weeks: (w: number) => boolean) => {
      const inWeeks = [...spentIn].filter(([week]) => weeks(week)).map(([, w]) => w);
      return showsOnePerson(new Set(inWeeks.flatMap(w => w.people)).size, inWeeks.reduce((t, w) => t + w.usd, 0));
    };
    const thisWeek = work.period === 'quarter' ? lastWeek + WEEK : lastWeek;
    if (STRETCHES.some(([from, to]) => small(w => w <= thisWeek - from * WEEK && w >= thisWeek - to * WEEK))) {
      return { ...work, spendUsd: null, trend: { ...work.trend, spendUsd: [] } };
    }
    weekHidden ||= [...spentIn.keys()].some(week => small(w => w === week));
  }
  // Part of a week set against a view that shows the whole of it would give what was spent in the rest,
  // which nothing here checks: a period still running shows its spend with no comparison.
  const shown = work.part ? { ...work, spendUsd: { ...work.spendUsd, before: null } } : work;
  return weekHidden ? { ...shown, trend: { ...shown.trend, spendUsd: [] } } : shown;
}
