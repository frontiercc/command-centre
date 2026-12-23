// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Colleagues' sessions of the same kind of work, with any one person left out.
import { and, eq, gte, inArray, lt, isNull } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import { openaiShown } from '@/lib/sources/openai-visibility';
import type { ModelRates, TokenUsage } from '@/lib/pulse/code/rates';
import { buildSessionTaskTypeMap } from '@/lib/finance/model-efficiency';
import type { ReviewSurface } from '@/lib/finance/spend-review/types';
import { chunks, type Client } from '@/lib/finance/spend-review/batches';
import { addUsage, addNum, type ModelTally, type TallyLike, type SpendsWithout, spendsWithout, newTally, tallySession, mainModel } from '@/lib/finance/spend-review/tally';
import {
  type SessionAcc, codeSpendBySession, coworkSpendBySession, chatgptSpendInGroups, codexSpendBySession,
} from '@/lib/finance/spend-review/session-spend';
import { coworkTiers, producedOutput, sessionTools } from '@/lib/finance/spend-review/session-facts';

export function toolKey(type: 'skill' | 'connector', name: string): string {
  return `${type}\u0000${name}`;
}
export function splitToolKey(key: string): ['skill' | 'connector', string] {
  const i = key.indexOf('\u0000');
  return [key.slice(0, i) as 'skill' | 'connector', key.slice(i + 1)];
}

export interface PeerKind {
  users: { readonly size: number };
  sessionCount: number;
  sessionSpends: SpendsWithout;
  spendByModel: Map<string, number>;
  toolUsers: Map<string, { readonly size: number }>;
  toolSessions: Map<string, number>;
  byModel: Map<string, TallyLike>;
  usageByModel: Map<string, TokenUsage>;
}

/** One person's sessions of a kind of work over the peer window. */
export interface UserKindShare {
  sessions: number;
  sessionSpends: number[];
  spendByModel: Map<string, number>;
  toolSessions: Map<string, number>;
  /** Sessions by the model that carried most of their spend. */
  byModel: Map<string, ModelTally>;
  usageByModel: Map<string, TokenUsage>;
}

/** Everyone's sessions of each kind of work, kept per person so any one person can be left out. */
interface Population {
  byKind: Map<string, Map<string, UserKindShare>>;
  toolNames: string[];
}

/**
 * Everyone's sessions of the given kinds of work (keys `${surface}:${workKey}`, or null for
 * every kind) in the window. Built once; `peersExcluding` then gives any person's
 * colleagues, so the index and each review work routes out the same way.
 */
export async function buildPopulation(client: Client, rates: ModelRates, start: number, end: number, kindKeys: string[] | null): Promise<Population> {
  // Codex sessions ('codex:' ids) carry Claude Code's kinds of work and ChatGPT
  // conversations ('chatgpt:' ids) Cowork's, but each is its own population: a
  // person's ChatGPT work is compared with colleagues' ChatGPT work only.
  const wantedKinds = kindKeys && new Set(kindKeys);
  const kindsOf = (prefix: string) => (kindKeys ?? []).filter(k => k.startsWith(`${prefix}:`)).map(k => k.slice(prefix.length + 1));
  const codeKinds = [...new Set([...kindsOf('code'), ...kindsOf('codex')])];
  const coworkKinds = [...new Set([...kindsOf('cowork'), ...kindsOf('chatgpt')])];
  const sessionKind = new Map<string, string>(); // sessionId → `${surface}:${kind}`
  const sessionTier = new Map<string, number>();

  if (!kindKeys || codeKinds.length) {
    const csc = schema.codeSessionClassifications;
    const css = schema.codeSessionStats;
    const rows = await client
      .select({ session_id: csc.session_id, work_type: csc.work_type, tier: csc.tier })
      .from(csc)
      .innerJoin(css, eq(css.session_id, csc.session_id))
      .where(and(kindKeys ? inArray(csc.work_type, codeKinds) : undefined, eq(csc.status, 'classified'), gte(css.last_at, start), lt(css.first_at, end)));
    for (const r of rows) {
      const kind = `${r.session_id.startsWith('codex:') ? 'codex' : 'code'}:${r.work_type}`;
      if (wantedKinds && !wantedKinds.has(kind)) continue;
      sessionKind.set(r.session_id, kind);
      sessionTier.set(r.session_id, Number(r.tier));
    }
  }

  if (!kindKeys || coworkKinds.length) {
    // Candidate sessions carrying any of the labels, then the same per-session
    // collapse every person's own sessions go through.
    const pc = schema.pulseClassifications;
    const cm = schema.coworkMessages;
    const cand = await client
      .selectDistinct({ session_id: cm.session_id })
      .from(pc)
      .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
      .where(and(kindKeys ? inArray(pc.task_type, coworkKinds) : undefined, isNull(cm.product), gte(cm.occurred_at, start), lt(cm.occurred_at, end)));
    for (const [sid, kind] of await buildSessionTaskTypeMap(client, cand.map(r => r.session_id))) {
      const key = `${sid.startsWith('chatgpt:') ? 'chatgpt' : 'cowork'}:${kind}`;
      if (!wantedKinds || wantedKinds.has(key)) sessionKind.set(sid, key);
    }
  }

  const byKind = new Map<string, Map<string, UserKindShare>>();
  const toolNames = new Set<string>();
  /** One session into its person's share of its kind of work. */
  const add = (acc: SessionAcc, tier: number | null, produced: boolean | null, t: { skills: Set<string>; connectors: Set<string> } | undefined) => {
    const kind = sessionKind.get(acc.sessionId)!;
    const users = byKind.get(kind) ?? new Map<string, UserKindShare>();
    byKind.set(kind, users);
    const u: UserKindShare = users.get(acc.userId) ?? { sessions: 0, sessionSpends: [], spendByModel: new Map(), toolSessions: new Map(), byModel: new Map(), usageByModel: new Map() };
    users.set(acc.userId, u);
    u.sessions += 1;
    if (acc.priced) u.sessionSpends.push(acc.spend);
    for (const [m, v] of acc.spendByModel) addNum(u.spendByModel, m, v);
    for (const [m, us] of acc.usageByModel) addUsage(u.usageByModel, m, us);
    const main = mainModel(acc.spendByModel);
    if (main) {
      const tally = u.byModel.get(main) ?? newTally();
      u.byModel.set(main, tally);
      tallySession(tally, { userId: acc.userId, spend: acc.priced ? acc.spend : null, produced, tier });
    }
    if (!t) return;
    for (const [type, names] of [['skill', t.skills], ['connector', t.connectors]] as const) {
      for (const name of names) {
        addNum(u.toolSessions, toolKey(type, name), 1);
        toolNames.add(name);
      }
    }
  };

  // Sessions are read a batch at a time and added up before the next, so a big hub never holds
  // them all at once.
  const idsOf = (surface: ReviewSurface) => [...sessionKind.entries()].filter(([, k]) => k.startsWith(`${surface}:`)).map(([sid]) => sid);
  const codeLike = async (surface: 'code' | 'codex') => {
    for (const sessionIds of chunks(idsOf(surface))) {
      const [spend, tools] = await Promise.all([
        surface === 'code'
          ? codeSpendBySession(client, rates, start, end, { sessionIds }, new Set())
          : codexSpendBySession(client, rates, start, end, { sessionIds }),
        sessionTools(client, sessionIds),
      ]);
      for (const acc of spend.values()) add(acc, sessionTier.get(acc.sessionId) ?? null, null, tools.get(acc.sessionId));
    }
  };
  const cowork = async () => {
    for (const sessionIds of chunks(idsOf('cowork'))) {
      const [spend, tools, tiers, produced] = await Promise.all([
        coworkSpendBySession(client, rates, start, end, { sessionIds }),
        sessionTools(client, sessionIds), coworkTiers(client, sessionIds), producedOutput(client, sessionIds),
      ]);
      for (const acc of spend.values()) add(acc, tiers.get(acc.sessionId) ?? null, produced.get(acc.sessionId) ?? null, tools.get(acc.sessionId));
    }
  };
  const chatgpt = async () => {
    if (idsOf('chatgpt').length === 0) return;
    for await (const accs of chatgptSpendInGroups(client, rates, start, end)) {
      const wanted = accs.filter(a => sessionKind.has(a.sessionId));
      const ids = wanted.map(a => a.sessionId);
      const [tools, tiers] = await Promise.all([sessionTools(client, ids), coworkTiers(client, ids)]);
      for (const acc of wanted) add(acc, tiers.get(acc.sessionId) ?? null, null, tools.get(acc.sessionId));
    }
  };
  // Claude's two together, then OpenAI's: neither pair needs the other's answer.
  await Promise.all([codeLike('code'), cowork()]);
  await Promise.all([codeLike('codex'), chatgpt()]);
  return { byKind, toolNames: [...toolNames] };
}

/** Gives a builder its colleagues: for its own kinds of work, or shared (shareColleagues). */
export type ColleaguesSource = typeof buildPopulation;

/**
 * Colleagues for every kind of work, read once and given to each review that asks: the index and
 * the reviews opened from it, or a report's reviews, compare with the same people in the same
 * window, and reading them is most of a review's work. Read again after `freshMs`, for another
 * window, when a price or the ChatGPT and Codex switch changes, or when `cleared` gives a new
 * answer (a person was erased). One window is held at a time.
 */
export function shareColleagues(freshMs = Infinity, cleared: () => Promise<number> = async () => 0): ColleaguesSource {
  let held: { key: string; at: number; population: Promise<Population> } | null = null;
  return async (client, rates, start, end) => {
    const now = Date.now();
    // What the figures depend on besides the data: the window, the model prices, and whether ChatGPT and Codex count.
    const key = JSON.stringify([Math.floor((end - 1) / 86400), await openaiShown(), await cleared(), rates]);
    if (!held || held.key !== key || now - held.at >= freshMs) {
      const mine = { key, at: now, population: buildPopulation(client, rates, start, end, null) };
      mine.population.catch(() => { if (held === mine) held = null; });
      held = mine;
    }
    return held.population;
  };
}

/**
 * Everyone's figures for one kind of work, added up once. Colleagues for any
 * one person are these totals with that person taken out (peersExcluding),
 * rather than everyone else added up again for each person: that was a pass
 * over the whole population per person, about 100 million steps at 10,000
 * people.
 */
interface PeerTotals {
  users: number;
  sessionCount: number;
  /** Ascending. */
  sessionSpends: number[];
  spendByModel: Map<string, { sum: number; users: number }>;
  toolUsers: Map<string, number>;
  toolSessions: Map<string, number>;
  byModel: Map<string, { people: number; sessions: number; spends: number[]; measured: number; produced: number; tiered: number; deep: number }>;
  usageByModel: Map<string, { usage: TokenUsage; users: number }>;
}

const peerTotalsCache = new WeakMap<Map<string, UserKindShare>, PeerTotals>();
const ascending = (a: number, b: number) => a - b;
const inOrder = (spends: number[] | undefined): number[] => spends ? [...spends].sort(ascending) : [];

function peerTotals(pop: Map<string, UserKindShare>): PeerTotals {
  const cached = peerTotalsCache.get(pop);
  if (cached) return cached;
  const t: PeerTotals = { users: 0, sessionCount: 0, sessionSpends: [], spendByModel: new Map(), toolUsers: new Map(), toolSessions: new Map(), byModel: new Map(), usageByModel: new Map() };
  for (const u of pop.values()) {
    t.users += 1;
    t.sessionCount += u.sessions;
    for (const v of u.sessionSpends) t.sessionSpends.push(v);
    for (const [m, v] of u.spendByModel) { const e = t.spendByModel.get(m) ?? { sum: 0, users: 0 }; e.sum += v; e.users += 1; t.spendByModel.set(m, e); }
    for (const [k, n] of u.toolSessions) { addNum(t.toolSessions, k, n); addNum(t.toolUsers, k, 1); }
    for (const [m, tl] of u.byModel) {
      const e = t.byModel.get(m) ?? { people: 0, sessions: 0, spends: [], measured: 0, produced: 0, tiered: 0, deep: 0 };
      e.people += tl.people.size;
      e.sessions += tl.sessions;
      for (const v of tl.spends) e.spends.push(v);
      e.measured += tl.measured; e.produced += tl.produced; e.tiered += tl.tiered; e.deep += tl.deep;
      t.byModel.set(m, e);
    }
    for (const [m, us] of u.usageByModel) {
      const e = t.usageByModel.get(m) ?? { usage: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0 }, users: 0 };
      e.usage = { inputTokens: e.usage.inputTokens + us.inputTokens, outputTokens: e.usage.outputTokens + us.outputTokens, cacheCreationTokens: e.usage.cacheCreationTokens + us.cacheCreationTokens, cacheReadTokens: e.usage.cacheReadTokens + us.cacheReadTokens };
      e.users += 1;
      t.usageByModel.set(m, e);
    }
  }
  t.sessionSpends.sort(ascending);
  for (const e of t.byModel.values()) e.spends.sort(ascending);
  peerTotalsCache.set(pop, t);
  return t;
}

/** Colleagues for one kind of work: everyone in it but `userId`. Exactly what adding up everyone else gives. */
export function peersExcluding(pop: Map<string, UserKindShare>, userId: string): PeerKind {
  const t = peerTotals(pop);
  const u = pop.get(userId);
  const size = (n: number) => ({ size: n });
  const spendByModel = new Map<string, number>();
  for (const [m, e] of t.spendByModel) {
    const mine = u?.spendByModel.get(m);
    const users = e.users - (mine !== undefined ? 1 : 0);
    if (users > 0) spendByModel.set(m, e.sum - (mine ?? 0));
  }
  const toolUsers = new Map<string, { readonly size: number }>();
  const toolSessions = new Map<string, number>();
  for (const [k, n] of t.toolUsers) {
    const users = n - (u?.toolSessions.has(k) ? 1 : 0);
    if (users > 0) {
      toolUsers.set(k, size(users));
      toolSessions.set(k, (t.toolSessions.get(k) ?? 0) - (u?.toolSessions.get(k) ?? 0));
    }
  }
  const byModel = new Map<string, TallyLike>();
  for (const [m, e] of t.byModel) {
    const mine = u?.byModel.get(m);
    const people = e.people - (mine ? mine.people.size : 0);
    if (people <= 0 && !mine) continue;
    if (people <= 0) continue;
    byModel.set(m, {
      people: size(people),
      sessions: e.sessions - (mine?.sessions ?? 0),
      spends: spendsWithout(e.spends, inOrder(mine?.spends)),
      measured: e.measured - (mine?.measured ?? 0), produced: e.produced - (mine?.produced ?? 0),
      tiered: e.tiered - (mine?.tiered ?? 0), deep: e.deep - (mine?.deep ?? 0),
    });
  }
  const usageByModel = new Map<string, TokenUsage>();
  for (const [m, e] of t.usageByModel) {
    const mine = u?.usageByModel.get(m);
    if (e.users - (mine ? 1 : 0) <= 0) continue;
    usageByModel.set(m, mine ? {
      inputTokens: e.usage.inputTokens - mine.inputTokens, outputTokens: e.usage.outputTokens - mine.outputTokens,
      cacheCreationTokens: e.usage.cacheCreationTokens - mine.cacheCreationTokens, cacheReadTokens: e.usage.cacheReadTokens - mine.cacheReadTokens,
    } : { ...e.usage });
  }
  return {
    users: size(t.users - (u ? 1 : 0)),
    sessionCount: t.sessionCount - (u?.sessions ?? 0),
    sessionSpends: spendsWithout(t.sessionSpends, inOrder(u?.sessionSpends)),
    spendByModel, toolUsers, toolSessions, byModel, usageByModel,
  };
}
