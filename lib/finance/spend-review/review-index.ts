// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Builds the index: everyone's month in one pass.
import { monthToCompare } from '@/lib/finance/months';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { getTypedClient } from '@/lib/db/client';
import { monthBounds } from '@/lib/finance/period';
import { getCodeModelRates, type OpenAiProduct, type TokenUsage } from '@/lib/pulse/code/rates';
import { buildSessionTaskTypeMap } from '@/lib/finance/model-efficiency';
import { buildChargeback, mergeUsersById } from '@/lib/finance/chargeback';
import { logError } from '@/lib/api/errors';
import { UNMATCHED_USER_ID } from '@/lib/finance/unmatched';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';
import { PEER_WINDOW_DAYS, MIN_PEER_USERS, MIN_PEER_SESSIONS, MIN_WORK_SHARE_FOR_ROUTES } from '@/lib/finance/spend-review/limits';
import type { ReviewSurface } from '@/lib/finance/spend-review/types';
import type { SpendReviewPerson, SpendReviewTopRoute, SpendReviewIndex } from '@/lib/finance/spend-review/index-types';
import { chunks } from '@/lib/finance/spend-review/batches';
import { peopleById } from '@/lib/finance/spend-review/people';
import { loadCodeDefs, workLabel } from '@/lib/finance/spend-review/work-labels';
import { median, bySpend, addUsage, addNum, type ModelTally, newTally, tallySession, mainModel } from '@/lib/finance/spend-review/tally';
import { rereadShare, contextAdvice } from '@/lib/finance/spend-review/model-advice';
import {
  type SessionAcc, sessionsWithSpend, codeSpendBySession, coworkSpendBySession, chatgptSpendInGroups, codexSpendBySession,
} from '@/lib/finance/spend-review/session-spend';
import { codeWorkTypes, coworkTiers, producedOutput } from '@/lib/finance/spend-review/session-facts';
import { scheduledTaskNames, scheduledTasksFrom } from '@/lib/finance/spend-review/scheduled-tasks';
import { buildPopulation, peersExcluding, type ColleaguesSource } from '@/lib/finance/spend-review/peers';
import {
  suggestionKey, emptyTools, routesFor, toolsUsedByUser, libraryEntries, pickTopRoute, indexRoute,
} from '@/lib/finance/spend-review/routes';
import {
  efficiencyVendorOf, rankEfficiency, newComparison, efficiencyFigures, newReach, addReach,
} from '@/lib/finance/spend-review/efficiency';

export function priorPeriod(period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Fewest people whose spend makes up half of the total. */
export function halfSpendCount(spends: number[]): number | null {
  const sorted = spends.filter(v => v > 0).sort((a, b) => b - a);
  const total = sorted.reduce((a, b) => a + b, 0);
  if (sorted.length < 4 || total <= 0) return null;
  let acc = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i];
    if (acc >= total / 2) return i + 1;
  }
  return sorted.length;
}

interface PersonKind {
  surface: ReviewSurface;
  workKey: string | null;
  spend: number;
  usageByModel: Map<string, TokenUsage>;
  byModel: Map<string, ModelTally>;
  /** ChatGPT only: by main model, where its sessions ran (the Chat tab, ChatGPT Work or both). */
  products: Map<string, OpenAiProduct[]>;
}

/**
 * Everyone with Code or Cowork activity in the month, highest spend first.
 * Totals are FinOps's own chargeback figures. Main kind of work and the route
 * count use the same session grouping and the same `routesFor` as a person's
 * review, worked out for everyone in one pass rather than one review each.
 */
export async function buildSpendReviewIndex(
  period: string, nowS: number = Math.floor(Date.now() / 1000), colleagues: ColleaguesSource = buildPopulation,
): Promise<SpendReviewIndex> {
  const client = await getTypedClient();
  const codeDefs = await loadCodeDefs();
  const rates = await getCodeModelRates();
  const { start, end } = monthBounds(period);

  const report = await buildChargeback(period, nowS);
  let prior: Awaited<ReturnType<typeof buildChargeback>> | null = null;
  // Null: last month is part-deleted, so nobody's change can be worked out.
  const previous = await monthToCompare(period, nowS);
  let priorCouldNotBeRead = false;
  if (previous) {
    try { prior = await buildChargeback(previous, nowS); } catch (err) { logError(`spend review: ${previous}`, err); priorCouldNotBeRead = true; }
  }
  const priorByUser = new Map<string, number>();
  // A person who moved department has a part in each department's list: merged back into one (mergeUsersById).
  for (const u of prior ? mergeUsersById([...prior.costCentres.flatMap(c => c.users), ...prior.unallocated.users]) : []) priorByUser.set(u.userId, u.totalUsd);

  const tokenSum = (t: { input: number; output: number; cacheWrite: number; cacheRead: number }) => t.input + t.output + t.cacheWrite + t.cacheRead;
  const everyone = mergeUsersById([...report.costCentres.flatMap(c => c.users), ...report.unallocated.users]);
  // Spend with no person on it stays in the total and is given its own line, never a row or a person counted.
  const unmatchedUsd = everyone.find(u => u.userId === UNMATCHED_USER_ID)?.totalUsd ?? 0;
  // People whose use had no price are listed as not priced, whichever product it was.
  const users = everyone.filter(u => u.userId !== UNMATCHED_USER_ID && (u.totalUsd > 0 || tokenSum(u.tokens) > 0 || u.unpricedOnly));

  // Every session this month, grouped per person by kind of work.
  const kindsByUser = new Map<string, Map<string, PersonKind>>();
  const orgUsage = new Map<string, TokenUsage>();
  const orgKindSpend = new Map<string, number>();
  let orgSessionSpend = 0;
  const addSession = (acc: SessionAcc, workKey: string | null, tier: number | null, prod: boolean | null) => {
    const key = `${acc.surface}:${workKey ?? 'unclassified'}`;
    const kinds = kindsByUser.get(acc.userId) ?? new Map<string, PersonKind>();
    kindsByUser.set(acc.userId, kinds);
    const k: PersonKind = kinds.get(key) ?? { surface: acc.surface, workKey, spend: 0, usageByModel: new Map(), byModel: new Map(), products: new Map() };
    kinds.set(key, k);
    k.spend += acc.spend;
    for (const [m, u] of acc.usageByModel) { addUsage(k.usageByModel, m, u); if (!(acc.surface === 'chatgpt' || acc.surface === 'codex')) addUsage(orgUsage, m, u); }
    const main = mainModel(acc.spendByModel);
    if (main) {
      const t = k.byModel.get(main) ?? newTally();
      k.byModel.set(main, t);
      tallySession(t, { userId: acc.userId, spend: acc.priced ? acc.spend : null, produced: prod, tier });
      if (acc.openaiProducts?.length) k.products.set(main, [...new Set([...(k.products.get(main) ?? []), ...acc.openaiProducts])]);
    }
    if (workKey) addNum(orgKindSpend, key, acc.spend);
    orgSessionSpend += acc.spend;
  };
  const automatedByUser = new Map<string, number>();
  // Each person's sessions that belong to a scheduled task: the only ones needed again below.
  const accsByUser = new Map<string, SessionAcc[]>();
  const allTaskNames = new Map<string, string>();
  const keepScheduled = (accs: Iterable<SessionAcc>, names: Map<string, string>) => {
    for (const [sid, name] of names) allTaskNames.set(sid, name);
    for (const a of accs) {
      if (!names.has(a.sessionId)) continue;
      const list = accsByUser.get(a.userId) ?? [];
      list.push(a);
      accsByUser.set(a.userId, list);
    }
  };
  // Read a batch of sessions at a time and added up before the next, so a big hub never holds
  // the whole month at once.
  for (const surface of ['code', 'codex'] as const) {
    for (const sessionIds of chunks(await sessionsWithSpend(client, surface, start, end))) {
      const [accs, work, names] = await Promise.all([
        surface === 'code'
          ? codeSpendBySession(client, rates, start, end, { sessionIds }, new Set())
          : codexSpendBySession(client, rates, start, end, { sessionIds }),
        codeWorkTypes(client, sessionIds),
        surface === 'code' ? scheduledTaskNames(client, sessionIds) : new Map<string, string>(),
      ]);
      for (const acc of accs.values()) {
        const w = work.get(acc.sessionId);
        if (w?.workType === AUTOMATED_WORK_TYPE) automatedByUser.set(acc.userId, (automatedByUser.get(acc.userId) ?? 0) + 1);
        addSession(acc, w?.workType ?? null, w?.tier ?? null, null);
      }
      keepScheduled(accs.values(), names);
    }
  }
  for (const sessionIds of chunks(await sessionsWithSpend(client, 'cowork', start, end))) {
    const [accs, work, tiers, produced, names] = await Promise.all([
      coworkSpendBySession(client, rates, start, end, { sessionIds }),
      buildSessionTaskTypeMap(client, sessionIds), coworkTiers(client, sessionIds), producedOutput(client, sessionIds), scheduledTaskNames(client, sessionIds),
    ]);
    for (const acc of accs.values()) addSession(acc, work.get(acc.sessionId) ?? null, tiers.get(acc.sessionId) ?? null, produced.get(acc.sessionId) ?? null);
    keepScheduled(accs.values(), names);
  }
  for await (const accs of chatgptSpendInGroups(client, rates, start, end)) {
    const ids = accs.map(a => a.sessionId);
    const [work, tiers] = await Promise.all([buildSessionTaskTypeMap(client, ids), coworkTiers(client, ids)]);
    for (const acc of accs) addSession(acc, work.get(acc.sessionId) ?? null, tiers.get(acc.sessionId) ?? null, null);
  }

  // Colleagues, once for everyone.
  const peerEnd = Math.min(end, nowS);
  const peerStart = peerEnd - PEER_WINDOW_DAYS * 86400;
  const kindKeys = [...orgKindSpend.keys()];
  const population = await colleagues(client, rates, peerStart, peerEnd, kindKeys);
  const toolsByUser = await toolsUsedByUser(client, peerStart, peerEnd, null);
  const library = await libraryEntries(client, population.toolNames);
  const peopleInfo = await peopleById(client, users.map(u => u.userId));

  const reach = { claude: newReach(), openai: newReach() };
  const reviewed = (u: typeof users[number]): SpendReviewPerson => {
    const info = peopleInfo.get(u.userId);
    const department = info?.department ?? null;
    const kinds = kindsByUser.get(u.userId) ?? new Map<string, PersonKind>();
    const personTotal = [...kinds.values()].reduce((a, k) => a + k.spend, 0);
    let mainWork: SpendReviewPerson['mainWork'] = null;
    // Distinct suggestions: Slack suggested for three kinds of work is one suggestion.
    const suggestions = new Set<string>();
    const candidates: SpendReviewTopRoute[] = [];
    // Each vendor's work is scored on its own: a Claude score never borrows OpenAI sessions, or the reverse.
    const comp = { claude: newComparison(), openai: newComparison() };
    // Biggest first, then by name, so equal kinds of work always lead in the same order.
    for (const [key, k] of [...kinds].sort((a, b) => bySpend(a[1].spend, b[1].spend) || (a[0] < b[0] ? -1 : 1))) {
      if (!k.workKey) continue;
      const share = personTotal > 0 ? k.spend / personTotal : 0;
      if (k.spend > 0 && !mainWork) mainWork = { label: workLabel(k.surface, k.workKey, codeDefs), surface: k.surface, share };
      const pop = population.byKind.get(key);
      if (!pop) continue;
      const p = peersExcluding(pop, u.userId);
      if (p.users.size < MIN_PEER_USERS || p.sessionSpends.length < MIN_PEER_SESSIONS) continue;
      const mine = [...k.byModel.values()];
      // Each priced session's spend, scored one by one against colleagues' median (efficiencyRatio).
      const mySpends = mine.flatMap(t => t.spends);
      if (mySpends.length) {
        const c = comp[efficiencyVendorOf(k.surface)];
        c.kinds.push({ spends: mySpends, peerMedian: median(p.sessionSpends) });
        c.sessions += mine.reduce((a, t) => a + t.sessions, 0);
        c.tiered += mine.reduce((a, t) => a + t.tiered, 0);
        c.deep += mine.reduce((a, t) => a + t.deep, 0);
        for (const t of p.byModel.values()) { c.peerTiered += t.tiered; c.peerDeep += t.deep; }
      }
      // Every route counted is also a candidate for the one the index leads with, so the two agree.
      const work = { workLabel: workLabel(k.surface, k.workKey, codeDefs), surface: k.surface, workShare: share };
      const context = share >= MIN_WORK_SHARE_FOR_ROUTES ? contextAdvice(k.usageByModel, p.usageByModel, rates) : null;
      if (context) { suggestions.add('context'); candidates.push(indexRoute(context, work)); }
      for (const r of routesFor({ share, spendUsd: k.spend, surface: k.surface, byModel: k.byModel, usageByModel: k.usageByModel, products: k.products }, p, toolsByUser.get(u.userId) ?? emptyTools(), library, department, rates).routes) {
        suggestions.add(suggestionKey(r));
        candidates.push(indexRoute(r, work));
      }
    }
    // Scheduled tasks on a costly model count as suggestions too, as the person's page shows them.
    for (const t of scheduledTasksFrom(accsByUser.get(u.userId) ?? [], allTaskNames, () => null, rates)) {
      if (!t.cheaperFamilies.length) continue;
      suggestions.add(`scheduled:${t.surface}:${t.name}`);
      candidates.push({
        kind: 'scheduled', name: t.name, fromModel: t.costlyModel, cheaperFamilies: t.cheaperFamilies,
        workLabel: t.name, surface: t.surface, workShare: personTotal > 0 ? t.spendUsd / personTotal : 0, estSavingUsd: null,
      });
    }
    const figs = { claude: efficiencyFigures(comp.claude), openai: efficiencyFigures(comp.openai) };
    addReach(reach.claude, comp.claude, figs.claude);
    addReach(reach.openai, comp.openai, figs.openai);
    return {
      userId: u.userId,
      displayName: info?.displayName ?? u.displayName,
      email: info?.email ?? null,
      department,
      codeUsd: u.codeUsd,
      coworkUsd: u.coworkUsd,
      ...(u.chatgptUsd !== undefined ? { chatgptUsd: u.chatgptUsd, codexUsd: u.codexUsd ?? 0 } : {}),
      totalUsd: u.totalUsd,
      priorTotalUsd: priorByUser.get(u.userId) ?? null,
      unpricedOnly: u.totalUsd === 0,
      mainWork,
      routeCount: suggestions.size,
      automatedRuns: automatedByUser.get(u.userId) ?? 0,
      topRoute: pickTopRoute(candidates),
      _efficiency: figs,
    };
  };
  const people: SpendReviewPerson[] = [];
  for (const [i, u] of users.entries()) {
    people.push(reviewed(u));
    // On a big hub this is seconds of arithmetic: let other people's requests in between.
    if (i % 25 === 24) await new Promise(resolve => setImmediate(resolve));
  }
  people.sort((a, b) => bySpend(a.totalUsd, b.totalUsd) || (a.userId < b.userId ? -1 : 1));
  const efficiency = rankEfficiency(people, 'claude');
  // ChatGPT and Codex hidden (the OpenAI panel): no OpenAI board, as every other OpenAI figure.
  const openaiOn = await openaiShown();
  const efficiencyOpenai = openaiOn ? rankEfficiency(people, 'openai') : [];
  for (const p of people) delete p._efficiency;

  const topWork = [...orgKindSpend.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => bySpend(a[1], b[1]) || (a[0] < b[0] ? -1 : 1))
    .slice(0, 3)
    .map(([key, v]) => {
      const [surface, ...rest] = key.split(':');
      return { label: workLabel(surface as ReviewSurface, rest.join(':'), codeDefs), surface: surface as ReviewSurface, share: orgSessionSpend > 0 ? v / orgSessionSpend : 0 };
    });

  return {
    period,
    openai: report.vendors !== undefined,
    people,
    efficiency,
    efficiencyOpenai,
    unpricedModels: [...new Set([...report.unpricedModels, ...(report.openaiUnpricedModels ?? [])])].sort(),
    summary: {
      totalUsd: report.grandTotalUsd,
      ...(unmatchedUsd > 0 ? { unmatchedUsd } : {}),
      priorKept: previous !== null,
      ...(priorCouldNotBeRead ? { priorCouldNotBeRead: true as const } : {}),
      priorTotalUsd: prior && prior.grandTotalUsd > 0 ? prior.grandTotalUsd : null,
      ...(report.vendors ? {
        vendors: { claudeUsd: report.vendors.claudeUsd, openaiUsd: report.vendors.openaiUsd },
        priorVendors: prior && prior.grandTotalUsd > 0
          ? (prior.vendors ? { claudeUsd: prior.vendors.claudeUsd, openaiUsd: prior.vendors.openaiUsd } : { claudeUsd: prior.grandTotalUsd, openaiUsd: 0 })
          : null,
      } : {}),
      people: people.length,
      halfSpendPeople: halfSpendCount(people.map(p => p.totalUsd)),
      topWork,
      peopleWithRoutes: people.filter(p => p.routeCount > 0).length,
      orgRereadShare: rereadShare(orgUsage, rates),
      efficiencyReach: { claude: reach.claude, openai: openaiOn ? reach.openai : null },
    },
  };
}
