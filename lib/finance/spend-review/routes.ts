// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The better routes offered for a kind of work, and the one the index leads with.
import { and, gte, inArray, lt } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import type { ModelRates, TokenUsage } from '@/lib/pulse/code/rates';
import type { OpenAiProduct } from '@/lib/pulse/code/rates';
import { isBuiltInTool } from '@/lib/finance/spend-review-builtins';
import { routeRank } from '@/lib/finance/spend-review-format';
import { MIN_PEER_USERS, MAX_TOOL_ROUTES, MIN_TOOL_SESSION_SHARE, MIN_WORK_SHARE_FOR_ROUTES } from '@/lib/finance/spend-review/limits';
import type { ReviewSurface, ReviewRoute, ModelFitRow } from '@/lib/finance/spend-review/types';
import type { SpendReviewTopRoute } from '@/lib/finance/spend-review/index-types';
import { type Client, inChunks, anyOf } from '@/lib/finance/spend-review/batches';
import { bySpend, type ModelTally } from '@/lib/finance/spend-review/tally';
import { deriveModelFit } from '@/lib/finance/spend-review/model-advice';
import { splitToolKey, toolKey, type PeerKind } from '@/lib/finance/spend-review/peers';

export function suggestionKey(r: ReviewRoute): string {
  if (r.kind === 'tool') return `tool:${r.toolType}:${r.name}`;
  if (r.kind === 'context') return 'context';
  return `model:${r.direction}:${r.toModel}`;
}

type Tools = { skills: Set<string>; connectors: Set<string> };
export function emptyTools(): Tools {
  return { skills: new Set(), connectors: new Set() };
}

/**
 * The better routes for one person's kind of work, given colleagues who did
 * enough of it. Nothing on work below MIN_WORK_SHARE_FOR_ROUTES of the
 * person's spend: it cannot change where the money goes. A skill or connector
 * must be used by MIN_PEER_USERS colleagues in at least MIN_TOOL_SESSION_SHARE
 * of their sessions of that work: a habit, not an occasional reach.
 */
export function routesFor(
  person: { share: number; spendUsd: number; surface: ReviewSurface; byModel: Map<string, ModelTally>; usageByModel: Map<string, TokenUsage>; products: Map<string, OpenAiProduct[]> },
  p: PeerKind,
  personTools: Tools,
  library: Map<string, { id: number; department: string | null }>,
  department: string | null,
  rates: ModelRates,
): { routes: ReviewRoute[]; models: ModelFitRow[] } {
  const fit = deriveModelFit(person.surface, person.byModel, p.byModel, person.usageByModel, rates, person.spendUsd, person.products);
  if (person.share < MIN_WORK_SHARE_FOR_ROUTES) return { routes: [], models: fit.rows };
  const toolRoutes: Extract<ReviewRoute, { kind: 'tool' }>[] = [];
  for (const [key, users] of p.toolUsers) {
    if (users.size < MIN_PEER_USERS) continue;
    const peerSessionShare = (p.toolSessions.get(key) ?? 0) / p.sessionCount;
    if (peerSessionShare < MIN_TOOL_SESSION_SHARE) continue;
    const [toolType, name] = splitToolKey(key);
    if (isBuiltInTool(toolType, name)) continue; // ships with Claude: nothing to adopt
    if ((toolType === 'skill' ? personTools.skills : personTools.connectors).has(name)) continue;
    const lib = library.get(name);
    // On the Board but restricted to another department: the person could not see it there.
    if (lib?.department && lib.department !== department) continue;
    toolRoutes.push({ kind: 'tool', toolType, name, peerUsers: users.size, peerSessionShare, libraryEntryId: lib?.id ?? null });
  }
  toolRoutes.sort((a, b) => b.peerUsers - a.peerUsers || b.peerSessionShare - a.peerSessionShare || (toolKey(a.toolType, a.name) < toolKey(b.toolType, b.name) ? -1 : 1));
  const routes: ReviewRoute[] = toolRoutes.slice(0, MAX_TOOL_ROUTES);
  if (fit.advice) routes.push(fit.advice);
  if (fit.trial) routes.push(fit.trial);
  return { routes, models: fit.rows };
}

/** Every skill and connector each person used in the window, any kind of work. Null = everyone. */
export async function toolsUsedByUser(client: Client, start: number, end: number, userIds: string[] | null): Promise<Map<string, Tools>> {
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;
  const out = new Map<string, Tools>();
  const get = (uid: string) => { let t = out.get(uid); if (!t) { t = emptyTools(); out.set(uid, t); } return t; };
  const skillWhere = and(gte(csi.occurred_at, start), lt(csi.occurred_at, end), userIds ? inArray(csi.user_id, userIds) : undefined);
  const connWhere = and(gte(cmi.occurred_at, start), lt(cmi.occurred_at, end), userIds ? inArray(cmi.user_id, userIds) : undefined);
  for (const r of await client.selectDistinct({ user_id: csi.user_id, name: csi.skill_name }).from(csi).where(skillWhere)) get(r.user_id).skills.add(r.name);
  for (const r of await client.selectDistinct({ user_id: cmi.user_id, name: cmi.mcp_server }).from(cmi).where(connWhere)) get(r.user_id).connectors.add(r.name);
  return out;
}

/** Board entries by name, with the department an entry is restricted to (null = everyone). Absent = not on the Board. */
export async function libraryEntries(client: Client, names: string[]): Promise<Map<string, { id: number; department: string | null }>> {
  const out = new Map<string, { id: number; department: string | null }>();
  if (!names.length) return out;
  const sle = schema.skillLibraryEntries;
  const rows = await inChunks(names, part => client
    .select({ id: sle.id, name: sle.name, department: sle.department })
    .from(sle).where(anyOf(sle.name, part)));
  // Claimed or not, an entry has a Board page to link to.
  for (const r of rows) out.set(r.name, { id: Number(r.id), department: r.department ?? null });
  return out;
}

/** The route to lead with: by routeRank, then largest estimated saving, then the bigger share of spend, then the first given. */
export function pickTopRoute(candidates: SpendReviewTopRoute[]): SpendReviewTopRoute | null {
  let best: SpendReviewTopRoute | null = null;
  for (const c of candidates) {
    if (!best) { best = c; continue; }
    const rc = routeRank(c), rb = routeRank(best);
    if (rc !== rb) { if (rc < rb) best = c; continue; }
    const a = c.estSavingUsd ?? -1;
    const b = best.estSavingUsd ?? -1;
    if ((bySpend(a, b) || bySpend(c.workShare, best.workShare)) < 0) best = c;
  }
  return best;
}

/** A route from routesFor (or context advice) as the index lists it. */
export function indexRoute(r: ReviewRoute, work: { workLabel: string; surface: ReviewSurface; workShare: number }): SpendReviewTopRoute {
  if (r.kind === 'tool') return { kind: 'tool', toolType: r.toolType, name: r.name, ...work, estSavingUsd: null };
  if (r.kind === 'context') return { kind: 'context', ...work, estSavingUsd: null };
  return { kind: 'model', direction: r.direction, fromModel: r.fromModel, toModel: r.toModel, priceRatio: r.priceRatio, ...(r.longPrompts ? { longPrompts: r.longPrompts } : {}), ...work, estSavingUsd: r.estSavingUsd };
}
