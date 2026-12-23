// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// So What's figures from single prompts, added up here rather than by the database: for tests that
// describe a team prompt by prompt, and to check the database's answers against.
import { MECHANISM_TASK_TYPES } from '@/lib/finance/model-efficiency';
import { NO_DEPARTMENT, type SessionKind } from '@/lib/pulse/cowork/judged-prompts';
import type { PromptRow } from '@/lib/pulse/cowork/work-groups';
import { outOfHours, type HoursRow, type JobRow } from '@/lib/pulse/cowork/so-what-finds';

export interface OnePrompt { user_id: string; department: string | null; tier: number; task_type: string; session_id: string | null; occurred_at: number }

const dept = (p: OnePrompt) => p.department || NO_DEPARTMENT;
const isWork = (p: OnePrompt) => !MECHANISM_TASK_TYPES.has(p.task_type);
function groupBy<T>(xs: T[], key: (x: T) => string): T[][] {
  const by = new Map<string, T[]>();
  for (const x of xs) by.set(key(x), [...(by.get(key(x)) ?? []), x]);
  return [...by.values()];
}
const distinct = (xs: Array<string | null>) => new Set(xs.filter(Boolean)).size;

export const promptRows = (ps: OnePrompt[]): PromptRow[] =>
  groupBy(ps, p => JSON.stringify([p.user_id, p.department, p.tier, p.task_type]))
    .map(g => ({ user_id: g[0].user_id, department: g[0].department, tier: g[0].tier, task_type: g[0].task_type, prompts: g.length }));

export const sessionKinds = (ps: OnePrompt[]): Map<string, SessionKind> =>
  new Map(groupBy(ps.filter(p => p.session_id && isWork(p)), p => p.session_id!).map(g => {
    const top = groupBy(g, p => p.task_type).sort((a, b) => b.length - a.length || a[0].task_type.localeCompare(b[0].task_type))[0];
    return [g[0].session_id!, {
      departments: [...new Set(top.map(dept))].sort(),
      taskType: top[0].task_type,
      deep: g.filter(p => p.tier >= 2).length / g.length > 0.5,
    }];
  }));

export const jobRows = (ps: OnePrompt[], withSkill: Set<string> = new Set()): JobRow[] =>
  groupBy(ps.filter(isWork), p => JSON.stringify([dept(p), p.task_type])).map(g => {
    const skilled = g.filter(p => p.session_id && withSkill.has(p.session_id));
    return {
      department: dept(g[0]), task_type: g[0].task_type, prompts: g.length, people: distinct(g.map(p => p.user_id)),
      sessions: distinct(g.map(p => p.session_id)), prompts_with_skill: skilled.length, sessions_with_skill: distinct(skilled.map(p => p.session_id)),
    };
  });

export const hoursRows = (ps: OnePrompt[], timezone: string): HoursRow[] =>
  groupBy(ps, dept).map(g => {
    const late = g.filter(p => outOfHours(p.occurred_at, timezone));
    return { department: dept(g[0]), prompts: g.length, late: late.length, people: distinct(g.map(p => p.user_id)), late_people: distinct(late.map(p => p.user_id)) };
  });
