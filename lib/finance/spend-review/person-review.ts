// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Builds one person's review for a month.
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { monthBounds } from '@/lib/finance/period';
import { getCodeModelRates, type TokenUsage } from '@/lib/pulse/code/rates';
import { codexActionCounts } from '@/lib/pulse/code/aggregator/scope-metrics';
import { rankModelsByPrice } from '@/lib/finance/model-tiering';
import {
  buildSessionTaskTypeMap, cachedTotal, computeCostByType, computeCacheEfficiency, tokenTotal, type ModelSpend,
} from '@/lib/finance/model-efficiency';
import {
  PEER_WINDOW_DAYS, MIN_PEER_USERS, MIN_PEER_SESSIONS, MIN_WORK_SHARE_FOR_ROUTES, MAX_SESSIONS_LISTED,
  MAX_OUTPUTS_PER_SESSION,
} from '@/lib/finance/spend-review/limits';
import type { ReviewSurface, ReviewSession, WorkRow, SpendReview } from '@/lib/finance/spend-review/types';
import { inChunks, anyOf } from '@/lib/finance/spend-review/batches';
import { resolvePerson } from '@/lib/finance/spend-review/people';
import { codeLike, loadCodeDefs, workLabel, workDefinition } from '@/lib/finance/spend-review/work-labels';
import { median, bySpend, addUsage, addNum, type ModelTally, newTally, tallySession, mainModel } from '@/lib/finance/spend-review/tally';
import { deriveModelFit, contextAdvice, withPersonSpend } from '@/lib/finance/spend-review/model-advice';
import {
  mergeSplits, type SessionAcc, productsOf, codeSpendBySession, coworkSpendBySession, chatgptSpendBySession,
  codexSpendBySession, openaiSpendSeen,
} from '@/lib/finance/spend-review/session-spend';
import { codeWorkTypes, coworkTiers, sessionTools, sessionSpan } from '@/lib/finance/spend-review/session-facts';
import { scheduledTaskNames, scheduledTasksFrom } from '@/lib/finance/spend-review/scheduled-tasks';
import { buildPopulation, peersExcluding, type ColleaguesSource } from '@/lib/finance/spend-review/peers';
import { emptyTools, routesFor, toolsUsedByUser, libraryEntries } from '@/lib/finance/spend-review/routes';

// ─── The review ──────────────────────────────────────────────────────────────

export async function buildSpendReview(
  userId: string,
  period: string,
  nowS: number = Math.floor(Date.now() / 1000),
  colleagues: ColleaguesSource = buildPopulation,
): Promise<SpendReview> {
  const client = await getTypedClient();
  const rates = await getCodeModelRates();
  const { start, end } = monthBounds(period);
  const person = await resolvePerson(client, userId);
  const codeDefs = await loadCodeDefs();
  const unpriced = new Set<string>();

  // 1. The person's sessions and spend this month.
  const codeAcc = await codeSpendBySession(client, rates, start, end, { userId }, unpriced, true);
  const coworkAcc = await coworkSpendBySession(client, rates, start, end, { userId });
  // Kept apart first: its cost in an hour with no reply on record is in no session.
  const chatgptUnpriced = new Set<string>();
  const chatgpt = await chatgptSpendBySession(client, rates, start, end, { userId }, chatgptUnpriced);
  for (const m of chatgptUnpriced) unpriced.add(m);
  const chatgptAcc = chatgpt.accs;
  const codexAcc = await codexSpendBySession(client, rates, start, end, { userId }, unpriced);
  const openai = await openaiSpendSeen(client);
  const codeIds = [...codeAcc.keys()];
  const coworkIds = [...coworkAcc.keys()];
  const chatgptIds = [...chatgptAcc.keys()];
  const codexIds = [...codexAcc.keys()];
  const accOf = (s: { surface: ReviewSurface; sessionId: string }) =>
    ({ code: codeAcc, cowork: coworkAcc, chatgpt: chatgptAcc, codex: codexAcc })[s.surface].get(s.sessionId)!;

  const codeWork = await codeWorkTypes(client, [...codeIds, ...codexIds]);
  const coworkWork = await buildSessionTaskTypeMap(client, [...coworkIds, ...chatgptIds]);
  const coworkTier = await coworkTiers(client, [...coworkIds, ...chatgptIds]);
  const tools = await sessionTools(client, [...codeIds, ...coworkIds, ...chatgptIds, ...codexIds]);

  const css = schema.codeSessionStats;
  const codeStats = new Map((await inChunks([...codeIds, ...codexIds], part => client
    .select({ session_id: css.session_id, first_at: css.first_at, last_at: css.last_at, active_secs: css.active_secs, prompts: css.user_msg_count, actions: css.tool_use_count, commits: css.commit_count })
    .from(css).where(anyOf(css.session_id, part)))).map(r => [r.session_id, r]));
  // A Codex session's actions and commits are in its own records, never in code_session_stats: read
  // where My Developer Pulse reads them.
  const codexCounts = await codexActionCounts(client, codexIds);
  const countsOf = (acc: SessionAcc) => {
    if (acc.surface === 'codex') return { actions: codexCounts.get(acc.sessionId)?.tools ?? 0, commits: codexCounts.get(acc.sessionId)?.commits ?? 0 };
    const st = codeStats.get(acc.sessionId);
    return { actions: st ? Number(st.actions) : null, commits: st ? Number(st.commits) : null };
  };

  const cws = schema.coworkSessionStats;
  const coworkStats = new Map((await inChunks(coworkIds, part => client
    .select({ session_id: cws.session_id, first_at: cws.first_event_at, last_at: cws.last_event_at, active_secs: cws.active_secs, actions: cws.tool_call_count, produced: cws.produced_output })
    .from(cws).where(anyOf(cws.session_id, part)))).map(r => [r.session_id, r]));

  const cst = schema.chatgptSessionTime;
  const chatgptStats = new Map((await inChunks(chatgptIds, part => client
    .select({ session_id: cst.session_id, first_at: cst.first_at, last_at: cst.last_at, active_secs: cst.active_secs })
    .from(cst).where(anyOf(cst.session_id, part)))).map(r => [r.session_id, r]));

  const cm = schema.coworkMessages;
  const promptCounts = new Map((await inChunks([...coworkIds, ...chatgptIds], part => client
    .select({ session_id: cm.session_id, n: sql<string>`COUNT(*)` })
    .from(cm).where(and(anyOf(cm.session_id, part), eq(cm.message_type, 'cowork_user_message')))
    .groupBy(cm.session_id))).map(r => [r.session_id, Number(r.n)]));

  const outputs = new Map<string, string[]>();
  for (const r of await inChunks(coworkIds, part => client
    .selectDistinct({ session_id: cm.session_id, name: cm.output_name })
    .from(cm).where(and(anyOf(cm.session_id, part), isNotNull(cm.output_name))))) {
    const list = outputs.get(r.session_id) ?? [];
    if (r.name && list.length < MAX_OUTPUTS_PER_SESSION) list.push(r.name);
    outputs.set(r.session_id, list);
  }

  const sessions: ReviewSession[] = [];
  for (const acc of [...codeAcc.values(), ...codexAcc.values()]) {
    const st = codeStats.get(acc.sessionId);
    const w = codeWork.get(acc.sessionId);
    const t = tools.get(acc.sessionId);
    const counts = countsOf(acc);
    sessions.push({
      surface: acc.surface, sessionId: acc.sessionId,
      startedAt: st ? Number(st.first_at) : null,
      endedAt: st ? Number(st.last_at) : null, scheduledTask: null,
      workKey: w?.workType ?? null, workLabel: workLabel(acc.surface, w?.workType ?? null, codeDefs), tier: w?.tier ?? null,
      activeSecs: st?.active_secs == null ? null : Number(st.active_secs),
      prompts: st ? Number(st.prompts) : null, actions: counts.actions,
      spendUsd: acc.priced ? acc.spend : null, hasUnpriced: acc.hasUnpriced,
      models: [...new Set([...acc.spendByModel.keys(), ...acc.usageByModel.keys()])],
      skills: t ? [...t.skills] : [], connectors: t ? [...t.connectors] : [], subagents: [...acc.subagents].sort(), outputs: [],
      commits: counts.commits, producedOutput: null,
    });
  }
  for (const acc of coworkAcc.values()) {
    const st = coworkStats.get(acc.sessionId);
    const key = coworkWork.get(acc.sessionId) ?? null;
    const t = tools.get(acc.sessionId);
    sessions.push({
      surface: 'cowork', sessionId: acc.sessionId,
      startedAt: st?.first_at == null ? null : Number(st.first_at),
      endedAt: st?.last_at == null ? null : Number(st.last_at), scheduledTask: null,
      workKey: key, workLabel: workLabel('cowork', key), tier: coworkTier.get(acc.sessionId) ?? null,
      activeSecs: st?.active_secs == null ? null : Number(st.active_secs),
      prompts: promptCounts.get(acc.sessionId) ?? 0, actions: st ? Number(st.actions) : null,
      spendUsd: acc.priced ? acc.spend : null, hasUnpriced: false,
      models: [...acc.spendByModel.keys()],
      skills: t ? [...t.skills] : [], connectors: t ? [...t.connectors] : [], subagents: [...acc.subagents].sort(), outputs: outputs.get(acc.sessionId) ?? [],
      commits: null, producedOutput: st?.produced == null ? null : Number(st.produced) === 1,
    });
  }
  for (const acc of chatgptAcc.values()) {
    const st = chatgptStats.get(acc.sessionId);
    const key = coworkWork.get(acc.sessionId) ?? null;
    const t = tools.get(acc.sessionId);
    sessions.push({
      surface: 'chatgpt', sessionId: acc.sessionId,
      startedAt: st ? Number(st.first_at) : null,
      endedAt: st ? Number(st.last_at) : null, scheduledTask: null,
      workKey: key, workLabel: workLabel('chatgpt', key), tier: coworkTier.get(acc.sessionId) ?? null,
      activeSecs: st ? Number(st.active_secs) : null,
      prompts: promptCounts.get(acc.sessionId) ?? 0, actions: null,
      spendUsd: acc.priced ? acc.spend : null, hasUnpriced: acc.hasUnpriced,
      models: [...new Set([...acc.spendByModel.keys(), ...acc.unpricedModels])],
      skills: t ? [...t.skills] : [], connectors: t ? [...t.connectors] : [], subagents: [], outputs: [],
      commits: null, producedOutput: null,
    });
  }

  // Scheduled tasks are Claude's (`<scheduled-task>` prompts); their advice names Claude models.
  const taskNames = await scheduledTaskNames(client, [...codeIds, ...coworkIds]);
  for (const s of sessions) s.scheduledTask = taskNames.get(s.sessionId) ?? null;
  const startedById = new Map(sessions.map(s => [s.sessionId, s.startedAt]));
  const scheduledTasks = scheduledTasksFrom([...codeAcc.values(), ...coworkAcc.values()], taskNames, id => startedById.get(id) ?? null, rates);

  const codeUsd = [...codeAcc.values()].reduce((a, s) => a + s.spend, 0);
  const coworkUsd = [...coworkAcc.values()].reduce((a, s) => a + s.spend, 0);
  const chatgptUnmatchedUsd = chatgpt.unmatchedByUser.get(userId) ?? 0;
  const chatgptUsd = [...chatgptAcc.values()].reduce((a, s) => a + s.spend, 0) + chatgptUnmatchedUsd;
  const codexUsd = [...codexAcc.values()].reduce((a, s) => a + s.spend, 0);
  const totalUsd = codeUsd + coworkUsd + chatgptUsd + codexUsd;

  const usedUnpriced = (accs: Map<string, SessionAcc>) => [...accs.values()].some(a => !a.priced);
  const notPriced: ReviewSurface[] = [
    ...(codeUsd === 0 && usedUnpriced(codeAcc) ? ['code' as const] : []),
    ...(coworkUsd === 0 && usedUnpriced(coworkAcc) ? ['cowork' as const] : []),
    ...(chatgptUsd === 0 && (chatgptUnpriced.size > 0 || usedUnpriced(chatgptAcc)) ? ['chatgpt' as const] : []),
    ...(codexUsd === 0 && usedUnpriced(codexAcc) ? ['codex' as const] : []),
  ];

  // 2. Group by kind of work.
  const groups = new Map<string, { surface: ReviewSurface; workKey: string | null; sessions: ReviewSession[]; accs: SessionAcc[] }>();
  for (const s of sessions) {
    const key = `${s.surface}:${s.workKey ?? 'unclassified'}`;
    const g = groups.get(key) ?? { surface: s.surface, workKey: s.workKey, sessions: [], accs: [] };
    g.sessions.push(s);
    g.accs.push(accOf(s));
    groups.set(key, g);
  }

  // 3. Colleagues doing the same kinds of work.
  const peerEnd = Math.min(end, nowS);
  const peerStart = peerEnd - PEER_WINDOW_DAYS * 86400;
  const kindKeys = [...groups.keys()].filter(k => !k.endsWith(':unclassified'));
  const population = await colleagues(client, rates, peerStart, peerEnd, kindKeys);
  const personTools = (await toolsUsedByUser(client, peerStart, peerEnd, [userId])).get(userId) ?? emptyTools();
  const library = await libraryEntries(client, population.toolNames);

  const work: WorkRow[] = [];
  for (const [key, g] of groups) {
    const spendUsd = g.accs.reduce((a, s) => a + s.spend, 0);
    const pricedSpends = g.accs.filter(s => s.priced).map(s => s.spend);
    const measured = g.sessions.filter(s => s.producedOutput !== null);
    const personSpendByModel = new Map<string, number>();
    const personUsageByModel = new Map<string, TokenUsage>();
    for (const a of g.accs) {
      for (const [m, v] of a.spendByModel) addNum(personSpendByModel, m, v);
      for (const [m, u] of a.usageByModel) addUsage(personUsageByModel, m, u);
    }
    const top = [...personSpendByModel.entries()].sort((a, b) => bySpend(a[1], b[1]) || (a[0] < b[0] ? -1 : 1))[0];
    const personByModel = new Map<string, ModelTally>();
    g.sessions.forEach((sess, i) => {
      const acc = g.accs[i];
      const main = mainModel(acc.spendByModel);
      if (!main) return;
      const t = personByModel.get(main) ?? newTally();
      personByModel.set(main, t);
      tallySession(t, { userId, spend: acc.priced ? acc.spend : null, produced: sess.producedOutput, tier: sess.tier });
    });

    const share = totalUsd > 0 ? spendUsd / totalUsd : 0;
    const pop = g.workKey ? population.byKind.get(key) : undefined;
    const p = pop ? peersExcluding(pop, userId) : undefined;
    const peerOk = !!p && p.users.size >= MIN_PEER_USERS && p.sessionSpends.length >= MIN_PEER_SESSIONS;
    const fit = p && peerOk
      ? routesFor({ share, spendUsd, surface: g.surface, byModel: personByModel, usageByModel: personUsageByModel, products: productsOf(g.accs) }, p, personTools, library, person.department, rates)
      // Too few colleagues: still show the person's own models for this work.
      : { routes: [], models: deriveModelFit(g.surface, personByModel, new Map(), personUsageByModel, rates, spendUsd, productsOf(g.accs)).rows };
    const models = withPersonSpend(fit.models, personSpendByModel, spendUsd, new Set(g.accs.flatMap(a => [...a.unpricedModels])));
    const context = g.workKey && share >= MIN_WORK_SHARE_FOR_ROUTES && p && peerOk ? contextAdvice(personUsageByModel, p.usageByModel, rates) : null;
    if (context) fit.routes.push(context);

    work.push({
      key, surface: g.surface, workKey: g.workKey, label: workLabel(g.surface, g.workKey, codeDefs), definition: workDefinition(g.surface, g.workKey, codeDefs),
      spendUsd, share, sessions: g.sessions.length,
      ...sessionSpan(g.sessions),
      typicalSessionUsd: median(pricedSpends),
      peer: p && p.users.size > 0 ? { users: p.users.size, sessions: p.sessionCount, typicalSessionUsd: peerOk ? median(p.sessionSpends) : null } : null,
      produced: g.surface === 'cowork' && measured.length > 0 ? { measured: measured.length, produced: measured.filter(s => s.producedOutput).length } : null,
      commits: codeLike(g.surface) ? g.sessions.reduce((a, s) => a + (s.commits ?? 0), 0) : null,
      deepSessions: g.sessions.filter(s => (s.tier ?? 0) >= 3).length,
      topModel: top && spendUsd > 0 ? { model: top[0], share: top[1] / spendUsd } : null,
      routes: fit.routes,
      models,
      split: mergeSplits(g.accs),
    });
  }
  // Spend first; unclassified always last.
  work.sort((a, b) => (a.workKey === null ? 1 : 0) - (b.workKey === null ? 1 : 0) || bySpend(a.spendUsd, b.spendUsd) || (a.key < b.key ? -1 : 1));

  sessions.sort((a, b) => bySpend(a.spendUsd ?? -1, b.spendUsd ?? -1) || (b.startedAt ?? 0) - (a.startedAt ?? 0) || (a.sessionId < b.sessionId ? -1 : 1));

  // 4. Cost drivers across the whole month, priced models only (as FinOps).
  const allSpend = new Map<string, number>();
  const allUsage = new Map<string, TokenUsage>();
  for (const a of [...codeAcc.values(), ...coworkAcc.values(), ...chatgptAcc.values(), ...codexAcc.values()]) {
    for (const [m, v] of a.spendByModel) addNum(allSpend, m, v);
    for (const [m, u] of a.usageByModel) addUsage(allUsage, m, u);
  }
  const modelOrder = rankModelsByPrice([...allSpend.keys()].sort(), rates);
  const spendByModelList: ModelSpend[] = modelOrder
    .map((model, i) => {
      const u = allUsage.get(model);
      return { model, tier: i + 1, spendUsd: allSpend.get(model) ?? 0, tokens: u ? tokenTotal(u) : 0, cachedTokens: u ? cachedTotal(u) : 0 };
    })
    .sort((a, b) => bySpend(a.spendUsd, b.spendUsd));
  const totalUsage: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 };
  for (const m of modelOrder) {
    const u = allUsage.get(m);
    if (!u) continue;
    totalUsage.inputTokens += u.inputTokens;
    totalUsage.outputTokens += u.outputTokens;
    totalUsage.cacheCreationTokens += u.cacheCreationTokens;
    totalUsage.cacheReadTokens += u.cacheReadTokens;
  }

  return {
    userId,
    displayName: person.displayName,
    email: person.email,
    department: person.department,
    period,
    periodStart: start,
    periodEnd: end,
    totals: { totalUsd, codeUsd, coworkUsd, chatgptUsd, codexUsd, chatgptUnmatchedUsd, sessions: sessions.length },
    openai,
    unpricedModels: [...unpriced].sort(),
    notPriced,
    work,
    sessions: sessions.slice(0, MAX_SESSIONS_LISTED),
    sessionsTotal: sessions.length,
    scheduledTasks,
    peerWindowDays: PEER_WINDOW_DAYS,
    modelEfficiency: {
      modelOrder,
      spendByModel: spendByModelList,
      costByType: computeCostByType(spendByModelList, allUsage, rates),
      cacheEfficiency: computeCacheEfficiency(totalUsage),
    },
  };
}
