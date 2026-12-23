// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What each session cost, read separately for Claude Code, Claude Cowork, ChatGPT and Codex.
import { codeUsageIn, readCodeUsage } from '@/lib/pulse/code/usage-daily';
import { coworkUsageIn, readCoworkUsage } from '@/lib/pulse/cowork/usage-daily';
import { and, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { schema } from '@/lib/db/schema';
import { priceTokens, type ModelRates, type TokenUsage } from '@/lib/pulse/code/rates';
import { normalizeModelId, type OpenAiProduct } from '@/lib/pulse/code/rates';
import { SpendSplitAcc, type SpendSplit } from '@/lib/finance/where-money-went';
import { chatgptSessionShares, codexSessionTurns } from '@/lib/finance/spend-review-openai';
import type { ReviewSurface } from '@/lib/finance/spend-review/types';
import { type Client, chunks, inChunks, anyOf } from '@/lib/finance/spend-review/batches';
import { addUsage, addNum, mainModel } from '@/lib/finance/spend-review/tally';

/** One kind of work's split, merged from its sessions. */
export function mergeSplits(accs: SessionAcc[]): SpendSplit {
  const all = new SpendSplitAcc();
  for (const a of accs) all.merge(a.split);
  return all.result();
}

export interface SessionAcc {
  surface: ReviewSurface;
  sessionId: string;
  userId: string;
  spend: number;
  priced: boolean;
  hasUnpriced: boolean;
  /** Models in the session with no price (Code only). */
  unpricedModels: Set<string>;
  spendByModel: Map<string, number>;
  usageByModel: Map<string, TokenUsage>;
  /** Filled only for the person under review (not the colleague population). */
  split: SpendSplitAcc;
  subagents: Set<string>;
  /** ChatGPT only: the Chat tab, ChatGPT Work, or both, from the session's replies. */
  openaiProducts?: OpenAiProduct[];
}

/**
 * One key per model, so a dated or provider-decorated name and its plain name are one row
 * (`claude-haiku-4-5-20251001` and `claude-haiku-4-5` both read "Claude Haiku 4.5"): the rate
 * table's plain name when it prices the same. A name an admin priced differently keeps its own row.
 * Spend is priced from the name as reported, before this.
 */
export function modelKey(model: string, rates: ModelRates): string {
  const n = normalizeModelId(model);
  const plain = rates[n.replace(/-\d{8}$/, '')] ? n.replace(/-\d{8}$/, '') : rates[n] ? n : null;
  if (!plain || plain === model) return model;
  const own = rates[model];
  const same = !own || (own.in === rates[plain].in && own.out === rates[plain].out && own.cacheRead === rates[plain].cacheRead && own.cacheWrite === rates[plain].cacheWrite);
  return same ? plain : model;
}

/** ChatGPT session id → where it ran (the Chat tab, ChatGPT Work, or both), from its replies' source. */
async function chatgptProducts(client: Client, sessionIds: string[]): Promise<Map<string, OpenAiProduct[]>> {
  const rp = schema.openaiReplies;
  const out = new Map<string, OpenAiProduct[]>();
  for (const r of await inChunks(sessionIds, part => client
    .selectDistinct({ session_id: rp.session_id, source: rp.source })
    .from(rp).where(and(anyOf(rp.session_id, part), inArray(rp.source, ['chatgpt_chat', 'chatgpt_work']))))) {
    const list = out.get(r.session_id) ?? [];
    list.push(r.source === 'chatgpt_work' ? 'work' : 'chat');
    out.set(r.session_id, list);
  }
  return out;
}

/** For a group of ChatGPT sessions: by each session's main model, the products those sessions ran in. */
export function productsOf(accs: SessionAcc[]): Map<string, OpenAiProduct[]> {
  const sets = new Map<string, Set<OpenAiProduct>>();
  for (const a of accs) {
    const main = mainModel(a.spendByModel);
    if (!main || !a.openaiProducts?.length) continue;
    const s = sets.get(main) ?? new Set<OpenAiProduct>();
    for (const p of a.openaiProducts) s.add(p);
    sets.set(main, s);
  }
  return new Map([...sets].map(([m, s]) => [m, [...s]]));
}

type SessionFilter = { userId: string } | { sessionIds: string[] };

function newAcc(surface: ReviewSurface, sessionId: string, userId: string): SessionAcc {
  return { surface, sessionId, userId, spend: 0, priced: false, hasUnpriced: false, unpricedModels: new Set(), spendByModel: new Map(), usageByModel: new Map(), split: new SpendSplitAcc(), subagents: new Set() };
}

/** Code spend per session (priced per model). `userId` null = everyone in `sessionIds`. */
export async function codeSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number,
  filter: SessionFilter,
  unpriced: Set<string>,
  withSplit = false,
): Promise<Map<string, SessionAcc>> {
  // From the Claude Code daily totals (lib/pulse/code/usage-daily.ts). The subagent/skill split
  // groups finer, so it is asked for only for the person under review, never for the colleague
  // population.
  type Row = { session_id: string; user_id: string | null; model: string | null; i: string; o: string; cw: string; cr: string; agent: string | null; skill: string | null; recorded: boolean; calls: string };
  const read = (rawWhere?: SQL, summaryWhere?: SQL) => readCodeUsage<Row>(sql`
    SELECT session_id, NULLIF(user_id, '') AS user_id, NULLIF(model, '') AS model,
           SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr,
           ${withSplit ? sql`NULLIF(agent_name, '')` : sql`NULL`} AS agent,
           ${withSplit ? sql`NULLIF(skill_name, '')` : sql`NULL`} AS skill,
           ${withSplit ? sql`(query_source <> '')` : sql`FALSE`} AS recorded,
           SUM(calls) AS calls
      FROM (${codeUsageIn(start, end, { rawWhere, summaryWhere })}) u
     GROUP BY session_id, NULLIF(user_id, ''), NULLIF(model, '')${withSplit ? sql`, NULLIF(agent_name, ''), NULLIF(skill_name, ''), (query_source <> '')` : sql``}`);
  const rows = 'userId' in filter
    ? await read(sql`m.user_id = ${filter.userId}`, sql`user_id = ${filter.userId}`)
    : await inChunks(filter.sessionIds, part => read(anyOf(sql`m.session_id`, part), anyOf(sql`session_id`, part)));

  const out = new Map<string, SessionAcc>();
  for (const r of rows) {
    if (!r.user_id) continue;
    const acc = out.get(r.session_id) ?? newAcc('code', r.session_id, r.user_id);
    out.set(r.session_id, acc);
    if (!r.model) continue;
    const usage: TokenUsage = { inputTokens: Number(r.i) || 0, outputTokens: Number(r.o) || 0, cacheCreationTokens: Number(r.cw) || 0, cacheReadTokens: Number(r.cr) || 0 };
    const usd = priceTokens(r.model, usage, rates);
    const model = modelKey(r.model, rates);
    if (withSplit) {
      const agent = r.agent || null;
      acc.split.add({ model, subagent: agent, skill: r.skill || null, sourceRecorded: r.recorded === true || !!agent, usd, calls: Number(r.calls) || 0 });
      if (agent) acc.subagents.add(agent);
    }
    if (usd === null) { acc.hasUnpriced = true; acc.unpricedModels.add(r.model); unpriced.add(r.model); continue; }
    acc.spend += usd;
    acc.priced = true;
    addNum(acc.spendByModel, model, usd);
    addUsage(acc.usageByModel, model, usage);
  }
  return out;
}

/** Cowork spend per session (the stored, measured cost_usd). */
export async function coworkSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number,
  filter: SessionFilter,
): Promise<Map<string, SessionAcc>> {
  // From the Cowork daily totals (lib/pulse/cowork/usage-daily.ts). Cowork only: Claude in Office
  // (product set) has no cost and its own estimated line (lib/finance/office-spend.ts), so it never
  // enters Cowork's kinds of work, colleague comparisons or advice.
  type Row = {
    session_id: string; user_id: string | null; model: string | null; agent_name: string | null; skill_name: string | null;
    recorded: boolean; calls: string; costed: string; cost: string | null; with_usage: string; i: string; o: string; cw: string; cr: string;
  };
  const read = (rawWhere?: SQL, summaryWhere?: SQL) => readCoworkUsage<Row>(sql`
    SELECT session_id, NULLIF(user_id, '') AS user_id, NULLIF(model, '') AS model,
           NULLIF(agent_name, '') AS agent_name, NULLIF(skill_name, '') AS skill_name, (query_source <> '') AS recorded,
           SUM(calls) AS calls, SUM(costed) AS costed, SUM(cost_usd) AS cost, SUM(with_usage) AS with_usage,
           SUM(input_tokens) AS i, SUM(output_tokens) AS o, SUM(cache_creation_tokens) AS cw, SUM(cache_read_tokens) AS cr
      FROM (${coworkUsageIn(start, end, { rawWhere, summaryWhere })}) u
     WHERE product = ''
     GROUP BY session_id, NULLIF(user_id, ''), NULLIF(model, ''), NULLIF(agent_name, ''), NULLIF(skill_name, ''), (query_source <> '')`);
  const rows = 'userId' in filter
    ? await read(sql`m.user_id = ${filter.userId}`, sql`user_id = ${filter.userId}`)
    : await inChunks(filter.sessionIds, part => read(anyOf(sql`m.session_id`, part), anyOf(sql`session_id`, part)));

  const out = new Map<string, SessionAcc>();
  for (const r of rows) {
    if (!r.user_id) continue;
    const acc = out.get(r.session_id) ?? newAcc('cowork', r.session_id, r.user_id);
    out.set(r.session_id, acc);
    const model = r.model ? modelKey(r.model, rates) : r.model;
    const calls = Number(r.calls) || 0;
    const costed = Number(r.costed) || 0;
    const cost = costed > 0 ? Number(r.cost) : null;
    const sourceRecorded = r.recorded === true || r.agent_name !== null;
    // The calls that carried a cost, and those that did not, as the calls one by one would add.
    if (costed > 0) acc.split.add({ model, subagent: r.agent_name, skill: r.skill_name, sourceRecorded, usd: cost, calls: costed });
    if (calls > costed) acc.split.add({ model, subagent: r.agent_name, skill: r.skill_name, sourceRecorded, usd: null, calls: calls - costed });
    if (r.agent_name) acc.subagents.add(r.agent_name);
    if (cost !== null && Number.isFinite(cost)) {
      acc.spend += cost;
      acc.priced = true;
      if (model) addNum(acc.spendByModel, model, cost);
    }
    if ((Number(r.with_usage) || 0) > 0 && model) {
      addUsage(acc.usageByModel, model, { inputTokens: Number(r.i) || 0, outputTokens: Number(r.o) || 0, cacheCreationTokens: Number(r.cw) || 0, cacheReadTokens: Number(r.cr) || 0 });
    }
  }
  return out;
}

/**
 * ChatGPT spend per conversation: each hour's cost shared across that hour's
 * replies (lib/finance/spend-review-openai.ts), so a session's figure is an
 * estimate. Cost with no reply to share it across is returned per person.
 */
export async function chatgptSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number, filter: SessionFilter | { userIds: string[] }, unpriced?: Set<string>,
): Promise<{ accs: Map<string, SessionAcc>; unmatchedByUser: Map<string, number> }> {
  // Hidden on the OpenAI panel: Spend Review reads as Claude-only.
  if (!(await openaiShown())) return { accs: new Map(), unmatchedByUser: new Map() };
  const shared = await chatgptSessionShares(client, rates, start, end, filter);
  const products = await chatgptProducts(client, [...shared.bySession.keys()]);
  const accs = new Map<string, SessionAcc>();
  for (const [sid, e] of shared.bySession) {
    const acc = newAcc('chatgpt', sid, e.userId);
    acc.openaiProducts = products.get(sid) ?? [];
    accs.set(sid, acc);
    for (const p of e.parts) {
      const model = p.model ? modelKey(p.model, rates) : p.model;
      acc.split.add({ model, subagent: null, skill: null, sourceRecorded: true, usd: p.usd, calls: p.replies });
      if (p.usd === null) { acc.hasUnpriced = true; if (p.model) acc.unpricedModels.add(p.model); continue; }
      acc.spend += p.usd;
      acc.priced = true;
      if (model) { addNum(acc.spendByModel, model, p.usd); addUsage(acc.usageByModel, model, p.usage); }
    }
  }
  if (unpriced) for (const m of shared.unpricedModels) unpriced.add(m);
  return { accs, unmatchedByUser: shared.unmatchedByUser };
}

/** Codex spend per session: each turn's tokens priced from the rates table. */
export async function codexSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number, filter: SessionFilter, unpriced?: Set<string>,
): Promise<Map<string, SessionAcc>> {
  if (!(await openaiShown())) return new Map();
  const { bySession, unpricedModels } = await codexSessionTurns(client, rates, start, end, filter);
  const accs = new Map<string, SessionAcc>();
  for (const [sid, e] of bySession) {
    const acc = newAcc('codex', sid, e.userId);
    accs.set(sid, acc);
    for (const p of e.parts) {
      const model = p.model ? modelKey(p.model, rates) : p.model;
      acc.split.add({ model, subagent: null, skill: null, sourceRecorded: true, usd: p.usd, calls: p.turns });
      if (p.usd === null) { acc.hasUnpriced = true; if (p.model) acc.unpricedModels.add(p.model); continue; }
      acc.spend += p.usd;
      acc.priced = true;
      if (model) { addNum(acc.spendByModel, model, p.usd); addUsage(acc.usageByModel, model, p.usage); }
    }
  }
  if (unpriced) for (const m of unpricedModels) unpriced.add(m);
  return accs;
}

/** Everyone's sessions with spend or tokens in the window: Claude Code, Codex or Cowork. */
export async function sessionsWithSpend(client: Client, surface: 'code' | 'codex' | 'cowork', start: number, end: number): Promise<string[]> {
  if (surface === 'codex') {
    if (!(await openaiShown())) return [];
    const ct = schema.codexTurns;
    return (await client.selectDistinct({ id: ct.session_id }).from(ct).where(and(gte(ct.started_at, start), lt(ct.started_at, end)))).map(r => r.id);
  }
  const rows = surface === 'code'
    ? await readCodeUsage<{ id: string }>(sql`SELECT DISTINCT session_id AS id FROM (${codeUsageIn(start, end)}) u`)
    : await readCoworkUsage<{ id: string }>(sql`SELECT DISTINCT session_id AS id FROM (${coworkUsageIn(start, end)}) u WHERE product = ''`);
  return rows.map(r => r.id);
}

/** People per batch of ChatGPT spend. */
const CHATGPT_PEOPLE = 1_000;

/**
 * Everyone's ChatGPT spend, a group of people at a time: an hour's cost is shared across all of
 * that person's replies in the hour, so a person is never split between groups. Nor is a
 * conversation: people who replied in the same one are read together, in the first group.
 */
export async function* chatgptSpendInGroups(client: Client, rates: ModelRates, start: number, end: number): AsyncGenerator<SessionAcc[]> {
  if (!(await openaiShown())) return;
  const rp = schema.openaiReplies;
  const inWindow = and(gte(rp.occurred_at, start), lt(rp.occurred_at, end));
  const people = (await client.selectDistinct({ id: rp.user_id }).from(rp).where(inWindow)).map(r => r.id);
  const shared = client.select({ id: rp.session_id }).from(rp).where(inWindow).groupBy(rp.session_id).having(sql`COUNT(DISTINCT ${rp.user_id}) > 1`);
  const together = new Set((await client.selectDistinct({ id: rp.user_id }).from(rp).where(and(inWindow, inArray(rp.session_id, shared)))).map(r => r.id));
  const groups = chunks(people.filter(id => !together.has(id)), CHATGPT_PEOPLE);
  if (together.size) groups.unshift([...together]);
  for (const userIds of groups) {
    yield [...(await chatgptSpendBySession(client, rates, start, end, { userIds })).accs.values()];
  }
}

/** True once OpenAI's Compliance API has sent a ChatGPT cost record or a Codex turn. */
export async function openaiSpendSeen(client: Client): Promise<boolean> {
  if (!(await openaiShown())) return false;
  const oc = schema.openaiCosts;
  const ct = schema.codexTurns;
  const a = await client.select({ id: oc.id }).from(oc).where(eq(oc.product, 'chatgpt')).limit(1);
  if (a.length) return true;
  return (await client.select({ id: ct.id }).from(ct).limit(1)).length > 0;
}
