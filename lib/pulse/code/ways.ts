// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * How the coding work is run: subagents and spec-driven development, for the organisation, a
 * department or one person (Developer Pulse Overview, Departments, Users and My Developer Pulse).
 * Measured, last 30 days, no model call.
 *
 * Subagents are Claude Code's: Codex records none. Spec-driven work covers both
 * (lib/pulse/code/spec-steps.ts).
 */
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { getCodeModelRates, priceTokens } from '@/lib/pulse/code/rates';
import { classifySubagent, type SubagentSource } from '@/lib/subagents/shared';
import { codeUsageIn, OPEN_END, readCodeUsage } from './usage-daily';
import { buildSpecFeatures, SPEC_APPROACH_LABELS, SPEC_STEPS, type SpecApproach, type SpecStep } from './spec-steps';
import { readSpecSteps } from './spec-store';

export const WAYS_WINDOW_DAYS = 30;
/** Rows a panel lists. */
export const WAYS_ROWS = 8;
/** Features a panel lists. */
export const WAYS_FEATURES = 12;

export interface SubagentUse {
  /** People who used Claude Code, and those of them who used a subagent. */
  people: number;
  peopleUsing: number;
  /** Different subagents used. */
  total: number;
  /** Their part of Claude Code's spend, and that spend; null when the viewer may not see it or nothing is priced. */
  spendUsd: number | null;
  shareOfSpend: number | null;
  rows: Array<{ name: string; source: SubagentSource; people: number; sessions: number; spendUsd: number | null }>;
}

export interface SpecUse {
  /** People who used Claude Code or Codex, and those of them who worked from a spec. */
  people: number;
  peopleUsing: number;
  features: number;
  /** Features that got at least this far. */
  steps: Array<{ step: SpecStep; features: number }>;
  approaches: Array<{ approach: SpecApproach; label: string; features: number; people: number }>;
  /** Each department's share of its developers who worked from a spec. Organisation only. */
  departments: Array<{ department: string; people: number; peopleUsing: number }>;
  /** The features, newest first. Names only for those who may see them; empty for the organisation. */
  list: Array<{ feature: string | null; label: string; reached: SpecStep; lastAt: number }>;
  /** Folder names are left out for this viewer. */
  namesHidden: boolean;
}

export interface WaysOfWorking { windowDays: number; subagents: SubagentUse | null; specs: SpecUse }

/** `userIds` undefined = the whole organisation. */
export async function buildWays(opts: { userIds?: string[]; vendor: 'all' | 'claude' | 'openai'; nowS?: number }): Promise<WaysOfWorking> {
  const nowS = opts.nowS ?? Math.floor(Date.now() / 1000);
  const since = nowS - WAYS_WINDOW_DAYS * 86_400;
  const [subagents, specs] = await Promise.all([
    opts.vendor === 'openai' ? null : subagentUse(since, nowS, opts.userIds),
    specUse(since, opts.vendor, opts.userIds),
  ]);
  return { windowDays: WAYS_WINDOW_DAYS, subagents, specs };
}

async function subagentUse(since: number, nowS: number, userIds?: string[]): Promise<SubagentUse> {
  const empty: SubagentUse = { people: 0, peopleUsing: 0, total: 0, spendUsd: null, shareOfSpend: null, rows: [] };
  if (userIds?.length === 0) return empty;
  const who = userIds ? sql`user_id IN (${sql.join(userIds.map(id => sql`${id}`), sql`, `)})` : undefined;
  const [used, rates] = await Promise.all([
    readCodeUsage<{ agent: string; qs: string | null; user_id: string; model: string; inp: string; outp: string; cw: string; cr: string; sessions: string[] }>(sql`
      SELECT agent_name AS agent, NULLIF(MAX(query_source), '') AS qs, user_id, model,
             SUM(input_tokens) AS inp, SUM(output_tokens) AS outp, SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr,
             CASE WHEN agent_name = '' THEN NULL ELSE array_agg(DISTINCT session_id) END AS sessions
        FROM (${codeUsageIn(since, OPEN_END, { nowS, rawWhere: who, summaryWhere: who })}) u
       WHERE model <> ''
       GROUP BY agent_name, user_id, model`),
    getCodeModelRates(),
  ]);
  const people = new Set<string>(), using = new Set<string>();
  let all: number | null = null, sub: number | null = null;
  const by = new Map<string, { qs: string | null; people: Set<string>; sessions: Set<string>; spend: number | null }>();
  for (const r of used) {
    const usd = priceTokens(r.model, { inputTokens: Number(r.inp), outputTokens: Number(r.outp), cacheCreationTokens: Number(r.cw), cacheReadTokens: Number(r.cr) }, rates);
    if (r.user_id) people.add(r.user_id);
    if (usd !== null) all = (all ?? 0) + usd;
    if (!r.agent) continue;
    if (r.user_id) using.add(r.user_id);
    if (usd !== null) sub = (sub ?? 0) + usd;
    const a = by.get(r.agent) ?? { qs: null, people: new Set<string>(), sessions: new Set<string>(), spend: null };
    a.qs ??= r.qs;
    if (r.user_id) a.people.add(r.user_id);
    for (const s of r.sessions ?? []) a.sessions.add(s);
    if (usd !== null) a.spend = (a.spend ?? 0) + usd;
    by.set(r.agent, a);
  }
  return {
    people: people.size, peopleUsing: using.size, total: by.size, spendUsd: sub,
    shareOfSpend: sub !== null && all ? sub / all : null,
    rows: [...by].map(([name, a]) => ({ name, source: classifySubagent(name, a.qs).source, people: a.people.size, sessions: a.sessions.size, spendUsd: a.spend }))
      .sort((a, b) => (b.spendUsd ?? 0) - (a.spendUsd ?? 0) || b.sessions - a.sessions || a.name.localeCompare(b.name))
      .slice(0, WAYS_ROWS),
  };
}

/** Everyone who prompted Claude Code or Codex in the window, with their department. */
async function developers(since: number, vendor: 'all' | 'claude' | 'openai', userIds?: string[]): Promise<Map<string, string | null>> {
  if (userIds?.length === 0) return new Map();
  const product = vendor === 'all' ? sql`` : vendor === 'openai' ? sql`AND m.source = 'codex'` : sql`AND m.source <> 'codex'`;
  const who = userIds ? sql`AND m.user_id IN (${sql.join(userIds.map(id => sql`${id}`), sql`, `)})` : sql``;
  const rows = await rawAll<{ id: string; department: string | null }>(await getTypedClient(), sql`
    SELECT p.user_id AS id, COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) AS department
      FROM (SELECT DISTINCT m.user_id FROM cowork_messages m
             WHERE m.surface = 'code' AND m.message_type = 'code_user_message' AND m.user_id IS NOT NULL AND m.occurred_at >= ${since} ${product} ${who}) p
      LEFT JOIN users u ON u.id = p.user_id
      LEFT JOIN LATERAL (SELECT department FROM admin_users WHERE linked_cowork_user_id = p.user_id ORDER BY created_at LIMIT 1) au ON true`);
  return new Map(rows.map(r => [r.id, r.department]));
}

async function specUse(since: number, vendor: 'all' | 'claude' | 'openai', userIds?: string[]): Promise<SpecUse> {
  const [people, steps] = await Promise.all([
    developers(since, vendor, userIds),
    readSpecSteps({ since, userIds, product: vendor === 'all' ? undefined : vendor }),
  ]);
  // Someone whose prompts are not sent still counts once their work shows a step.
  for (const s of steps) if (s.lastAt >= since && !people.has(s.userId)) people.set(s.userId, null);
  const features = buildSpecFeatures(steps, id => people.get(id) ?? null, since);
  const using = new Set(features.flatMap(f => f.people));
  const approaches = new Map<SpecApproach, { features: number; people: Set<string> }>();
  for (const f of features) {
    const a = approaches.get(f.approach) ?? { features: 0, people: new Set<string>() };
    a.features++;
    f.people.forEach(p => a.people.add(p));
    approaches.set(f.approach, a);
  }
  const departments = new Map<string, { people: number; peopleUsing: number }>();
  if (!userIds) for (const [id, department] of people) {
    if (!department) continue;
    const d = departments.get(department) ?? { people: 0, peopleUsing: 0 };
    d.people++;
    if (using.has(id)) d.peopleUsing++;
    departments.set(department, d);
  }
  return {
    people: people.size, peopleUsing: using.size, features: features.length,
    steps: SPEC_STEPS.map((step, i) => ({ step, features: features.filter(f => SPEC_STEPS.indexOf(f.reached) >= i).length })),
    approaches: [...approaches].map(([approach, a]) => ({ approach, label: SPEC_APPROACH_LABELS[approach], features: a.features, people: a.people.size }))
      .sort((a, b) => b.features - a.features || a.label.localeCompare(b.label)),
    departments: [...departments].map(([department, d]) => ({ department, ...d })).filter(d => d.peopleUsing > 0)
      .sort((a, b) => b.peopleUsing / b.people - a.peopleUsing / a.people || a.department.localeCompare(b.department)).slice(0, WAYS_ROWS),
    list: userIds ? features.slice(0, WAYS_FEATURES).map(f => ({ feature: f.feature, label: SPEC_APPROACH_LABELS[f.approach], reached: f.reached, lastAt: f.lastAt })) : [],
    namesHidden: false,
  };
}
