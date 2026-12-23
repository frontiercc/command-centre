// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Scheduled tasks: which sessions belong to one, and whether a cheaper model would do.
import { and, inArray, sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import type { ModelRates } from '@/lib/pulse/code/rates';
import { modelPrice } from '@/lib/finance/model-tiering';
import { normalizeModelId } from '@/lib/pulse/code/rates';
import type { ReviewSurface, ScheduledTask } from '@/lib/finance/spend-review/types';
import { type Client, inChunks, anyOf } from '@/lib/finance/spend-review/batches';
import { SAVE_MAX_COST_RATIO, MIN_SAVE_FLOOR_USD } from '@/lib/finance/spend-review/model-advice';
import { bySpend } from '@/lib/finance/spend-review/tally';
import type { SessionAcc } from '@/lib/finance/spend-review/session-spend';

/** Session id → scheduled-task name, for sessions whose prompt opens `<scheduled-task name="...">`. */
export async function scheduledTaskNames(client: Client, sessionIds: string[]): Promise<Map<string, string>> {
  const cm = schema.coworkMessages;
  const out = new Map<string, string>();
  for (const r of await inChunks(sessionIds, part => client
    .select({ session_id: cm.session_id, head: sql<string>`LEFT(${cm.content_full}, 300)` })
    .from(cm)
    .where(and(anyOf(cm.session_id, part), inArray(cm.message_type, ['code_user_message', 'cowork_user_message']), sql`${cm.content_full} LIKE '<scheduled-task%'`)))) {
    const name = scheduledTaskName(r.head);
    if (name && r.session_id && !out.has(r.session_id)) out.set(r.session_id, name);
  }
  return out;
}

/** Group a person's month of sessions into scheduled tasks. */
export function scheduledTasksFrom(
  accs: SessionAcc[], names: Map<string, string>, startedAt: (id: string) => number | null, rates: ModelRates,
): ScheduledTask[] {
  const groups = new Map<string, { surface: ReviewSurface; sessions: Array<{ startedAt: number | null; spendByModel: Map<string, number> }> }>();
  for (const a of accs) {
    const name = names.get(a.sessionId);
    if (!name) continue;
    const key = `${a.surface}:${name}`;
    const g = groups.get(key) ?? { surface: a.surface, sessions: [] };
    groups.set(key, g);
    g.sessions.push({ startedAt: startedAt(a.sessionId), spendByModel: a.spendByModel });
  }
  return [...groups.entries()]
    .map(([key, g]) => summariseScheduledTask(key.slice(key.indexOf(':') + 1), g.surface, g.sessions, rates))
    .sort((a, b) => bySpend(a.spendUsd, b.spendUsd) || (a.name < b.name ? -1 : 1));
}

/** One key per distinct suggestion, whichever kind of work it appears under. */
/** A scheduled run's prompt opens `<scheduled-task name="...">`; anything else is not one. */
export function scheduledTaskName(prompt: string | null | undefined): string | null {
  const m = /^\s*<scheduled-task\s+name="([^"]+)"/.exec(prompt ?? '');
  return m ? m[1] : null;
}

/** A scheduled task needs at least this many runs in the month, and this much spend, to get a suggestion. */
export const SCHEDULED_MIN_RUNS = 2;
export const SCHEDULED_MIN_USD = MIN_SAVE_FLOOR_USD;
/** At least this share of the task's spend must be on costly models before it is suggested. */
export const SCHEDULED_COSTLY_SHARE = 0.5;

/**
 * For a costly model (one a Sonnet model undercuts to at most SAVE_MAX_COST_RATIO of its price per
 * token, i.e. Opus and Fable class), the cheaper families worth trying: Sonnet, and Haiku when it also
 * clears the bar. Empty for an unpriced model, or a Sonnet/Haiku one (the suggestion
 * is about routine scheduled work running on Opus).
 */
export function cheaperFamiliesFor(model: string, rates: ModelRates): string[] {
  const r = rates[model] ?? rates[normalizeModelId(model)];
  if (!r) return [];
  const price = modelPrice(r);
  const undercuts = (needle: string) => Object.entries(rates).some(([m, rate]) =>
    m.startsWith('claude-') && m.includes(needle) && modelPrice(rate) > 0 && modelPrice(rate) <= price * SAVE_MAX_COST_RATIO);
  if (!undercuts('sonnet')) return [];
  return undercuts('haiku') ? ['Sonnet', 'Haiku'] : ['Sonnet'];
}

/** Pure: one scheduled task's figures and whether to suggest a cheaper model for it. */
export function summariseScheduledTask(
  name: string, surface: ReviewSurface, sessions: Array<{ startedAt: number | null; spendByModel: Map<string, number> }>, rates: ModelRates,
): ScheduledTask {
  const byModel = new Map<string, number>();
  const days = new Set<string>();
  for (const s of sessions) {
    for (const [m, v] of s.spendByModel) byModel.set(m, (byModel.get(m) ?? 0) + v);
    if (s.startedAt) days.add(new Date(s.startedAt * 1000).toISOString().slice(0, 10));
  }
  const spendUsd = [...byModel.values()].reduce((a, v) => a + v, 0);
  const ranked = [...byModel.entries()].filter(([, v]) => v > 0).sort((a, b) => bySpend(a[1], b[1]) || (a[0] < b[0] ? -1 : 1));
  const costly = ranked.filter(([m]) => cheaperFamiliesFor(m, rates).length > 0);
  const costlyUsd = costly.reduce((a, [, v]) => a + v, 0);
  const costlyShare = spendUsd > 0 ? costlyUsd / spendUsd : 0;
  const costlyModel = costly[0]?.[0] ?? null;
  const suggest = !!costlyModel && sessions.length >= SCHEDULED_MIN_RUNS && spendUsd >= SCHEDULED_MIN_USD && costlyShare >= SCHEDULED_COSTLY_SHARE;
  return {
    name, surface, runs: sessions.length, days: days.size, spendUsd,
    mainModel: ranked[0]?.[0] ?? null, costlyShare, costlyModel,
    cheaperFamilies: suggest ? cheaperFamiliesFor(costlyModel!, rates) : [],
  };
}
