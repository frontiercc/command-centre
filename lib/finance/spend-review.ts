// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Spend Review — one person's AI spend for a calendar month, by kind of work,
 * with what it produced and a better route where colleagues show one.
 *
 * Three questions, in this order:
 *   1. What is the money going on?  Spend by kind of work (Code + Cowork).
 *   2. Is it producing anything?    Output rate (Cowork) / commits (Code), depth.
 *   3. Is there a better route?     Skills and connectors colleagues use for the
 *                                   same kind of work, and a cheaper model where
 *                                   colleagues mostly use one.
 *
 * Spend reuses the FinOps primitives exactly (Code: `code_assistant_meta`
 * tokens priced with `priceTokens`; Cowork: the stored `cost_usd` on
 * `cowork_api_request` rows), so a person's month total here equals their
 * chargeback figure. An unpriced Code model is named, never priced at $0.
 *
 * The kind of work is AI-judged (Cowork per-message classifier collapsed per
 * session by `buildSessionTaskTypeMap`; Code session classifier `work_type`).
 * The month aligns with Anthropic's monthly spend-limit period (UTC calendar
 * month), so the review can sit beside the person's limit.
 *
 * Colleague comparisons use the trailing PEER_WINDOW_DAYS ending at the
 * review's end (or now), never the person's own sessions, and only show when
 * at least MIN_PEER_USERS other people did the same kind of work, so no figure
 * can be traced to one colleague. Colleagues are never named.
 */
import { codeUsageIn, readCodeUsage } from '@/lib/pulse/code/usage-daily';
import { coworkUsageIn, readCoworkUsage } from '@/lib/pulse/cowork/usage-daily';
import { and, eq, gte, inArray, lt, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { bestRecordFirst } from '@/lib/db/user-by-email';
import { monthBounds } from '@/lib/finance/period';
import { getCodeModelRates, priceTokens, type ModelRates, type TokenUsage } from '@/lib/pulse/code/rates';
import { rankModelsByPrice, estimateCeilingUsd, modelPrice } from '@/lib/finance/model-tiering';
import { normalizeModelId, OPENAI_SPECIALIST_MODELS, openaiModelOffered, type OpenAiProduct } from '@/lib/pulse/code/rates';
import { isBuiltInTool } from '@/lib/finance/spend-review-builtins';
import { buildSessionTaskTypeMap, computeCostByType, computeCacheEfficiency, type ModelSpend } from '@/lib/finance/model-efficiency';
import { formatTaskType } from '@/lib/pulse/events/capability';
import { codeWorkTypeLabel, codeWorkTypeDefinition } from '@/lib/pulse/code/work-type-labels';
import { getCodeWorkTypeDefinitions } from '@/lib/pulse/code/tier-config';
import { buildChargeback, mergeUsersById } from '@/lib/finance/chargeback';
import { SpendSplitAcc, type SpendSplit } from '@/lib/finance/where-money-went';
import { routeRank } from '@/lib/finance/spend-review-format';
import { chatgptSessionShares, codexSessionTurns, type OpenAiFilter } from '@/lib/finance/spend-review-openai';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';

export const PEER_WINDOW_DAYS = 90;
export const MIN_PEER_USERS = 3;
export const MIN_PEER_SESSIONS = 5;
export const MAX_TOOL_ROUTES = 3;
/** A skill or connector route needs colleagues to use it in at least this share of their sessions of that work. */
export const MIN_TOOL_SESSION_SHARE = 0.1;
/** Routes are only offered on work that is at least this share of the person's spend. */
export const MIN_WORK_SHARE_FOR_ROUTES = 0.1;
export const MAX_SESSIONS_LISTED = 50;
const MAX_OUTPUTS_PER_SESSION = 5;
const CHUNK = 1000;

type Client = Awaited<ReturnType<typeof getTypedClient>>;
/** Claude Code, Claude Cowork, and, with OpenAI's Compliance API connected, ChatGPT and Codex. */
export type ReviewSurface = 'code' | 'cowork' | 'chatgpt' | 'codex';
/** Codex is judged on Claude Code's kinds of work, ChatGPT on Cowork's. */
const codeLike = (s: ReviewSurface) => s === 'code' || s === 'codex';
export type { SpendSplit } from './where-money-went';

export interface ReviewSession {
  surface: ReviewSurface;
  sessionId: string;
  startedAt: number | null;
  /** Last event of the session (it may run on past this month, or have started before it). */
  endedAt: number | null;
  /** The scheduled task that started this session, if one did. */
  scheduledTask: string | null;
  workKey: string | null;
  workLabel: string | null;
  tier: number | null;
  activeSecs: number | null;
  prompts: number | null;
  actions: number | null;
  /** Priced spend this month; null when nothing in the session could be priced. */
  spendUsd: number | null;
  /** True when part of the session ran on a model with no rate. */
  hasUnpriced: boolean;
  models: string[];
  skills: string[];
  connectors: string[];
  /** Subagents that made model calls in this session this month. */
  subagents: string[];
  outputs: string[];
  commits: number | null;
  /** Cowork only: produced a file or artifact. Null = not measured. */
  producedOutput: boolean | null;
}

export type ReviewRoute =
  | { kind: 'tool'; toolType: 'skill' | 'connector'; name: string; peerUsers: number; peerSessionShare: number; libraryEntryId: number | null }
  | ModelAdvice
  | ContextAdvice;

export interface WorkRow {
  key: string;
  surface: ReviewSurface;
  workKey: string | null;
  label: string;
  /** The classifier's definition of this kind of work (Code), shown beside the label. */
  definition: string | null;
  spendUsd: number;
  share: number;
  sessions: number;
  /** Active time across this work's sessions (whole sessions, not just this month); null when none was measured. */
  activeSecs: number | null;
  /** First start and last event across this work's sessions, so a session running for days reads as such. */
  firstAt: number | null;
  lastAt: number | null;
  /** Median priced spend per session. */
  typicalSessionUsd: number | null;
  peer: { users: number; sessions: number; typicalSessionUsd: number | null } | null;
  produced: { measured: number; produced: number } | null;
  commits: number | null;
  deepSessions: number;
  topModel: { model: string; share: number } | null;
  routes: ReviewRoute[];
  /** Models colleagues use for this work beside the person's own figures. Empty when too few colleagues. */
  models: ModelFitRow[];
  /** Where this work's money went: main conversation vs subagents, by subagent and by skill. */
  split: SpendSplit;
}

export interface ScheduledTask {
  name: string;
  surface: ReviewSurface;
  /** Sessions this month, and the distinct UTC days they ran on. */
  runs: number;
  days: number;
  spendUsd: number;
  /** The model that carried most of the cost; null when nothing was priced. */
  mainModel: string | null;
  /** Share of the spend on models where a Sonnet or Haiku model costs at most 60% of the price per token. */
  costlyShare: number;
  /** The biggest of those costly models, named in the suggestion. */
  costlyModel: string | null;
  /** Cheaper families worth trying (e.g. ["Sonnet", "Haiku"]); empty = no suggestion. */
  cheaperFamilies: string[];
}

export interface SpendReview {
  userId: string;
  displayName: string;
  email: string | null;
  department: string | null;
  period: string;
  periodStart: number;
  periodEnd: number;
  /**
   * chatgptUsd includes chatgptUnmatchedUsd: ChatGPT cost in an hour with no
   * reply to share it across, so the total still equals FinOps's.
   */
  totals: { totalUsd: number; codeUsd: number; coworkUsd: number; chatgptUsd: number; codexUsd: number; chatgptUnmatchedUsd: number; sessions: number };
  /** The OpenAI Compliance API has sent ChatGPT cost records or Codex turns. */
  openai: boolean;
  unpricedModels: string[];
  work: WorkRow[];
  sessions: ReviewSession[];
  sessionsTotal: number;
  /** Scheduled tasks (sessions opened by `<scheduled-task name="...">`) this month, biggest spend first. */
  scheduledTasks: ScheduledTask[];
  peerWindowDays: number;
  /** The FinOps cost drivers for this person's month, from the same functions FinOps uses. */
  modelEfficiency: {
    modelOrder: string[];
    spendByModel: ModelSpend[];
    costByType: ReturnType<typeof computeCostByType>;
    cacheEfficiency: ReturnType<typeof computeCacheEfficiency>;
  };
}

// ─── Pure helpers ────────────────────────────────────────────────────────────

/** One kind of work's split, merged from its sessions. */
function mergeSplits(accs: SessionAcc[]): SpendSplit {
  const all = new SpendSplitAcc();
  for (const a of accs) all.merge(a.split);
  return all.result();
}

export function median(values: number[]): number | null {
  const v = values.filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The rubric's definition of each Code kind of work, as configured now. */
type CodeDefs = Map<string, string>;

function loadCodeDefs(): Promise<CodeDefs> {
  return getCodeWorkTypeDefinitions();
}

export function workLabel(surface: ReviewSurface, workKey: string | null, codeDefs?: CodeDefs): string {
  if (!workKey) return 'Not classified yet';
  if (codeLike(surface)) return codeWorkTypeLabel(workKey, codeDefs?.get(workKey));
  // Sentence case: "Autonomous workflow", not "Autonomous Workflow".
  const label = formatTaskType(workKey);
  return label.charAt(0) + label.slice(1).toLowerCase();
}

/** What the classifier was told a kind of work covers (Code only; the Cowork labels carry their own meaning). */
function workDefinition(surface: ReviewSurface, workKey: string | null, codeDefs?: CodeDefs): string | null {
  return codeLike(surface) && workKey ? codeWorkTypeDefinition(workKey, codeDefs?.get(workKey)) : null;
}

function addUsage(map: Map<string, TokenUsage>, model: string, u: TokenUsage): void {
  const e = map.get(model);
  map.set(model, e
    ? { inputTokens: e.inputTokens + u.inputTokens, outputTokens: e.outputTokens + u.outputTokens, cacheCreationTokens: e.cacheCreationTokens + u.cacheCreationTokens, cacheReadTokens: e.cacheReadTokens + u.cacheReadTokens }
    : { ...u });
}

function addNum(map: Map<string, number>, key: string, n: number): void {
  map.set(key, (map.get(key) ?? 0) + n);
}

/** Running figures for one model on one kind of work. */
export interface ModelTally {
  people: Set<string>;
  sessions: number;
  spends: number[];
  /** Cowork sessions whose output was measured / that produced a file. */
  measured: number;
  produced: number;
  /** Sessions with a tier / at Tier 3. */
  tiered: number;
  deep: number;
}

/** A tally as colleagues' figures read it: the people only counted. */
export type TallyLike = Omit<ModelTally, 'people'> & { people: { readonly size: number } };

export function newTally(): ModelTally {
  return { people: new Set(), sessions: 0, spends: [], measured: 0, produced: 0, tiered: 0, deep: 0 };
}

/** One session into a tally. `mainModel` is the model that carried most of its spend. */
export function tallySession(t: ModelTally, s: { userId: string; spend: number | null; produced: boolean | null; tier: number | null }): void {
  t.people.add(s.userId);
  t.sessions += 1;
  if (s.spend !== null) t.spends.push(s.spend);
  if (s.produced !== null) { t.measured += 1; if (s.produced) t.produced += 1; }
  if (s.tier !== null) { t.tiered += 1; if (s.tier >= 3) t.deep += 1; }
}

/** The model that carried most of a session's priced spend. */
export function mainModel(spendByModel: Map<string, number>): string | null {
  let best: string | null = null;
  let max = -1;
  for (const [m, v] of spendByModel) if (v > max) { max = v; best = m; }
  return best;
}

/** Below this many sessions with a measured outcome, a rate is not shown or compared. */
export const MIN_OUTCOME_SESSIONS = 5;
/** A cheaper model must cost at most this share of the current one per token (list price)... */
export const SAVE_MAX_COST_RATIO = 0.6;
/** A suggested model needs at least this many colleague sessions of the work behind it. */
export const MIN_ADVICE_SESSIONS = 20;
/** ...and its outcome rate may be at most this much lower. */
export const SAVE_MAX_OUTCOME_DROP = 0.1;
/** A dearer model must beat the current one's outcome rate by at least this much... */
export const STEP_UP_MIN_OUTCOME_GAIN = 0.15;
/** ...and cost at least this many times as much per token: a bigger model, not a sibling or an older one. */
export const STEP_UP_MIN_PRICE_RATIO = 1.5;
/** A save is worth suggesting at this much this month... */
export const MIN_SAVE_USD = 5;
/** ...or at this share of what the person spends on the work (early in a month the dollars are small)... */
export const MIN_SAVE_SHARE = 0.2;
/** The long-conversation line needs re-reading to be at least this share of the work's cost... */
export const REREAD_SHARE_MIN = 0.4;
/** ...and at least this much above colleagues' share for the same work (re-reading is the norm in Cowork). */
export const REREAD_ABOVE_PEERS = 0.15;
/** ...but never below this: trivial sums are not advice. */
export const MIN_SAVE_FLOOR_USD = 1;

export function savingWorthIt(saving: number | null, workSpendUsd: number | null): boolean {
  if (saving === null || saving < MIN_SAVE_FLOOR_USD) return false;
  return saving >= MIN_SAVE_USD || (workSpendUsd !== null && workSpendUsd > 0 && saving >= workSpendUsd * MIN_SAVE_SHARE);
}

export interface ModelFigures {
  sessions: number;
  people: number;
  typicalSessionUsd: number | null;
  /** Share of sessions that produced a file (Cowork). Null below MIN_OUTCOME_SESSIONS measured. */
  producedRate: number | null;
  /** Share of sessions at Tier 3. Null below MIN_OUTCOME_SESSIONS tiered. */
  deepRate: number | null;
}

export function figures(t: TallyLike): ModelFigures {
  return {
    sessions: t.sessions,
    people: t.people.size,
    typicalSessionUsd: median(t.spends),
    producedRate: t.measured >= MIN_OUTCOME_SESSIONS ? t.produced / t.measured : null,
    deepRate: t.tiered >= MIN_OUTCOME_SESSIONS ? t.deep / t.tiered : null,
  };
}

export interface ModelFitRow {
  model: string;
  /** This person's spend on the model for this work this month, and its share of that work's spend. Null = used but not priced. */
  spendUsd: number | null;
  spendShare: number;
  you: ModelFigures | null;
  /** Null when fewer than MIN_PEER_USERS colleagues or MIN_PEER_SESSIONS sessions used it for this work. */
  colleagues: ModelFigures | null;
}

export type ModelAdvice = {
  kind: 'model';
  /** save / step_up: colleagues' sessions back it. trial: much cheaper, but too few colleagues use it for this work to show results. */
  direction: 'save' | 'step_up' | 'trial';
  fromModel: string;
  toModel: string;
  /** Which outcome the comparison used; null = outcomes could not be compared for this work. */
  metric: 'produced' | 'deep' | null;
  from: { typicalSessionUsd: number | null; rate: number | null; basis: 'colleagues' | 'you' };
  to: { typicalSessionUsd: number | null; rate: number | null; people: number; sessions: number };
  /** Ceiling: this month's sessions on fromModel repriced to toModel. Save and trial. */
  estSavingUsd: number | null;
  /** toModel's list price per token as a share of fromModel's (0.25 = a quarter). */
  priceRatio: number;
  /** estSavingUsd as a share of the person's spend on this work (null when unknown). */
  savingShare: number | null;
};

/** Long conversations: most of the cost is re-reading earlier conversation (cache reads), which no model choice removes. */
export type ContextAdvice = { kind: 'context'; rereadShare: number; peerRereadShare: number };

/** Whose model it is. Model advice never crosses vendors: a ChatGPT conversation is never told to use Claude. */
export function modelVendor(model: string): 'anthropic' | 'openai' {
  return normalizeModelId(model).startsWith('claude-') ? 'anthropic' : 'openai';
}

function outcomeRate(f: ModelFigures, metric: 'produced' | 'deep'): number | null {
  return metric === 'produced' ? f.producedRate : f.deepRate;
}

/**
 * Model fit for one kind of work: each model colleagues use for it (enough of
 * them to compare) beside the person's own figures, and at most one piece of
 * advice. CCC does not measure answer quality, so the advice compares what
 * colleagues' sessions on each model cost and how often they produced a file
 * (Cowork) or reached Tier 3 — never that a model is "better".
 *
 *  - save:    a model colleagues use for this work (MIN_ADVICE_SESSIONS+
 *             sessions) costs at most SAVE_MAX_COST_RATIO as much per token,
 *             with an outcome rate no more than SAVE_MAX_OUTCOME_DROP lower
 *             (or none to compare) and MIN_SAVE_USD+ saved on own usage.
 *  - step_up: a model colleagues use (MIN_ADVICE_SESSIONS+ sessions) costs
 *             STEP_UP_MIN_PRICE_RATIO+ per token and reaches the outcome at
 *             least STEP_UP_MIN_OUTCOME_GAIN more often.
 *  - trial:   neither, but a much cheaper model exists that too few
 *             colleagues use for this work to show results; price alone.
 *
 * Per-token list price, not cost per session, decides cheaper/dearer:
 * session size differs between people (Sonnet 5 at
 * half Opus 5.5's price looked dearer per session). The evidence floor stops
 * a handful of sessions outweighing many (Fable 5.1's 5 sessions against
 * Opus 5.5's 53).
 *
 * The person's current model is the one most of their sessions of this work
 * ran on. Its baseline is colleagues' figures on it when there are enough,
 * else the person's own.
 */
export function deriveModelFit(
  surface: ReviewSurface,
  you: Map<string, ModelTally>,
  colleagues: Map<string, TallyLike>,
  personUsageByModel: Map<string, TokenUsage>,
  rates: ModelRates,
  /** The person's spend on this kind of work this month, for the share-based saving floor. */
  workSpendUsd: number | null = null,
  /**
   * ChatGPT only: by the person's model, where their sessions of this work on it ran (the Chat
   * tab, ChatGPT Work or both). Advice moves them off their current model, so it names only a
   * model offered wherever that model's sessions ran; unknown means Chat and Work.
   */
  chatgptProductsByModel: Map<string, OpenAiProduct[]> = new Map(),
): { rows: ModelFitRow[]; advice: ModelAdvice | null; trial: ModelAdvice | null } {
  const qualifies = (t: TallyLike | undefined) => !!t && t.people.size >= MIN_PEER_USERS && t.sessions >= MIN_PEER_SESSIONS;
  const models = new Set<string>([...you.keys(), ...[...colleagues.entries()].filter(([, t]) => qualifies(t)).map(([m]) => m)]);
  const ordered = rankModelsByPrice([...models], rates);
  for (const m of models) if (!ordered.includes(m)) ordered.push(m); // unpriced last
  const rows: ModelFitRow[] = ordered.map(model => ({
    model,
    spendUsd: 0,
    spendShare: 0,
    you: you.has(model) ? figures(you.get(model)!) : null,
    colleagues: qualifies(colleagues.get(model)) ? figures(colleagues.get(model)!) : null,
  }));

  const current = [...you.entries()].sort((a, b) => b[1].sessions - a[1].sessions)[0]?.[0];
  // No advice from an unpriced current model: its cost cannot be compared.
  if (!current || rankModelsByPrice([current], rates).length === 0) return { rows, advice: null, trial: null };
  const baseRow = rows.find(r => r.model === current)!;
  // Colleagues' figures for the current model only when there are enough of them; else the person's own.
  const baseColleagues = baseRow.colleagues && (colleagues.get(current)?.sessions ?? 0) >= MIN_ADVICE_SESSIONS ? baseRow.colleagues : null;
  const base = baseColleagues ?? baseRow.you!;
  const basis: 'colleagues' | 'you' = baseColleagues ? 'colleagues' : 'you';
  const preferred: Array<'produced' | 'deep'> = surface === 'cowork' ? ['produced', 'deep'] : ['deep'];

  const price = (m: string) => { const r = rates[m] ?? rates[normalizeModelId(m)]; return r ? modelPrice(r) : null; };
  const currentPrice = price(current)!;
  // Enough colleague sessions of this work on a model to trust its outcome figures.
  const evidenced = (m: string) => (colleagues.get(m)?.sessions ?? 0) >= MIN_ADVICE_SESSIONS;
  const vendor = modelVendor(current);
  // OpenAI: only a model the person can pick where they use their current one. ChatGPT's Chat
  // tab and ChatGPT Work offer different models (rate card), and colleagues' sessions mix the two.
  const ranOn = chatgptProductsByModel.get(current) ?? [];
  const products: OpenAiProduct[] = surface === 'codex' ? ['codex']
    : surface === 'chatgpt' ? (ranOn.length ? ranOn : ['chat', 'work'])
    : [];
  const offered = (m: string) => vendor === 'anthropic' || products.every(p => openaiModelOffered(normalizeModelId(m), p));
  const candidates = rows.filter(r => r.model !== current && modelVendor(r.model) === vendor && offered(r.model) && r.colleagues && price(r.model) !== null && evidenced(r.model));
  const usage = personUsageByModel.get(current);
  const savingTo = (m: string) => usage ? estimateCeilingUsd(usage, current, m, rates) : null;
  const sessionsOn = (m: string) => colleagues.get(m)?.sessions ?? 0;

  const savingShare = (v: number | null) => (v !== null && workSpendUsd && workSpendUsd > 0 ? v / workSpendUsd : null);

  // Save: clearly cheaper per token (list price, so session size does not
  // decide it), outcomes no more than SAVE_MAX_OUTCOME_DROP worse, worth it on
  // this person's own usage. Biggest saving first.
  const cheaper = candidates
    .filter(r => price(r.model)! <= currentPrice * SAVE_MAX_COST_RATIO)
    .map(r => ({ r, saving: savingTo(r.model) }))
    .sort((x, y) => (y.saving ?? 0) - (x.saving ?? 0));
  // The cheapest evidenced cheaper model whose results hold up, worth suggesting or not:
  // an untested trial must be a genuinely bigger step than this.
  let provenCheapestPrice: number | null = null;
  let save: ModelAdvice | null = null;
  for (const { r, saving } of cheaper) {
    // An outcome only compares when at least one side reached it: 0% against 0% says nothing.
    const metric = preferred.find(m => {
      const x = outcomeRate(base, m);
      const y = outcomeRate(r.colleagues!, m);
      return x !== null && y !== null && (x > 0 || y > 0);
    }) ?? null;
    if (metric && outcomeRate(r.colleagues!, metric)! < outcomeRate(base, metric)! - SAVE_MAX_OUTCOME_DROP) continue;
    provenCheapestPrice = Math.min(provenCheapestPrice ?? Infinity, price(r.model)!);
    if (save || !savingWorthIt(saving, workSpendUsd)) continue;
    save = {
      kind: 'model', direction: 'save', fromModel: current, toModel: r.model, metric,
      from: { typicalSessionUsd: base.typicalSessionUsd, rate: metric ? outcomeRate(base, metric) : null, basis },
      to: { typicalSessionUsd: r.colleagues!.typicalSessionUsd, rate: metric ? outcomeRate(r.colleagues!, metric) : null, people: r.colleagues!.people, sessions: sessionsOn(r.model) },
      estSavingUsd: saving, priceRatio: price(r.model)! / currentPrice, savingShare: savingShare(saving),
    };
  }

  // Step up (only when there is no save): clearly dearer per token, outcomes clearly better.
  let step: ModelAdvice | null = null;
  for (const metric of save ? [] : preferred) {
    const baseRate = outcomeRate(base, metric);
    if (baseRate === null) continue;
    const better = candidates
      .filter(r => price(r.model)! >= currentPrice * STEP_UP_MIN_PRICE_RATIO)
      .filter(r => (outcomeRate(r.colleagues!, metric) ?? -1) >= baseRate + STEP_UP_MIN_OUTCOME_GAIN)
      .sort((a, b) => outcomeRate(b.colleagues!, metric)! - outcomeRate(a.colleagues!, metric)!);
    if (better.length) {
      const r = better[0];
      step = {
        kind: 'model', direction: 'step_up', fromModel: current, toModel: r.model, metric,
        from: { typicalSessionUsd: base.typicalSessionUsd, rate: baseRate, basis },
        to: { typicalSessionUsd: r.colleagues!.typicalSessionUsd, rate: outcomeRate(r.colleagues!, metric), people: r.colleagues!.people, sessions: sessionsOn(r.model) },
        estSavingUsd: null, priceRatio: price(r.model)! / currentPrice, savingShare: null,
      };
      break;
    }
  }

  // Trial: a much cheaper model too few colleagues use for this work to show results.
  // Price alone, clearly labelled. Only when nothing cheaper is proven (a proven save is
  // the advice; a trial beside it would be a riskier copy) and never beside a step up.
  let trial: ModelAdvice | null = null;
  if (!step && provenCheapestPrice === null) {
    const cap = currentPrice * SAVE_MAX_COST_RATIO;
    const pick = Object.keys(rates)
      .filter(m => (vendor === 'anthropic'
        ? m.startsWith('claude-')
        // OpenAI: offered where this work ran, and never a research, law or cyber model.
        : modelVendor(m) === 'openai' && !OPENAI_SPECIALIST_MODELS.has(m) && offered(m))
        && (price(m) ?? 0) > 0 && !evidenced(m) && m !== current)
      .filter(m => price(m)! <= cap)
      .map(m => ({ m, saving: savingTo(m), used: colleagues.has(m) || you.has(m) }))
      .filter(x => savingWorthIt(x.saving, workSpendUsd))
      .sort((x, y) => price(x.m)! - price(y.m)! || Number(y.used) - Number(x.used) || x.m.length - y.m.length)[0];
    if (pick) {
      trial = {
        kind: 'model', direction: 'trial', fromModel: current, toModel: pick.m, metric: null,
        from: { typicalSessionUsd: base.typicalSessionUsd, rate: null, basis },
        to: { typicalSessionUsd: null, rate: null, people: colleagues.get(pick.m)?.people.size ?? 0, sessions: sessionsOn(pick.m) },
        estSavingUsd: pick.saving, priceRatio: price(pick.m)! / currentPrice, savingShare: savingShare(pick.saving),
      };
    }
  }
  return { rows, advice: save ?? step, trial };
}

/** Share of a usage mix's list-price cost that is re-reading earlier conversation (cache reads). Null with no priced usage. */
export function rereadShare(usageByModel: Map<string, TokenUsage>, rates: ModelRates): number | null {
  let reread = 0;
  let total = 0;
  for (const [m, u] of usageByModel) {
    const r = rates[m] ?? rates[normalizeModelId(m)];
    if (!r) continue;
    reread += u.cacheReadTokens * r.cacheRead;
    total += u.inputTokens * r.in + u.outputTokens * r.out + u.cacheCreationTokens * r.cacheWrite + u.cacheReadTokens * r.cacheRead;
  }
  return total > 0 ? reread / total : null;
}

/**
 * The long-conversation line: when re-reading earlier conversation is at least
 * REREAD_SHARE_MIN of this work's cost AND at least REREAD_ABOVE_PEERS above
 * colleagues' share for the same work. Re-reading is how Cowork works (41-74%
 * for most people), so only an outlier is advice.
 */
export function contextAdvice(person: Map<string, TokenUsage>, peers: Map<string, TokenUsage> | null, rates: ModelRates): ContextAdvice | null {
  const mine = rereadShare(person, rates);
  const theirs = peers ? rereadShare(peers, rates) : null;
  if (mine === null || theirs === null) return null;
  return mine >= REREAD_SHARE_MIN && mine >= theirs + REREAD_ABOVE_PEERS ? { kind: 'context', rereadShare: mine, peerRereadShare: theirs } : null;
}

/**
 * Adds the person's spend per model to the fit rows (including a model that
 * carried part of a session but was never its main model), ordered by that
 * spend, with models only colleagues used last.
 */
export function withPersonSpend(rows: ModelFitRow[], spendByModel: Map<string, number>, workSpend: number, unpricedModels: Set<string> = new Set()): ModelFitRow[] {
  const out = rows.map(r => ({ ...r }));
  for (const m of [...spendByModel.keys(), ...unpricedModels]) {
    if (!out.some(r => r.model === m)) out.push({ model: m, spendUsd: 0, spendShare: 0, you: null, colleagues: null });
  }
  for (const r of out) {
    const v = spendByModel.get(r.model);
    // Used but never priced: say so, never $0.
    r.spendUsd = v === undefined && unpricedModels.has(r.model) ? null : v ?? 0;
    r.spendShare = workSpend > 0 && r.spendUsd !== null ? r.spendUsd / workSpend : 0;
  }
  return out.sort((a, b) => (b.spendUsd ?? -1) - (a.spendUsd ?? -1));
}

// ─── DB helpers ──────────────────────────────────────────────────────────────

function chunks<T>(arr: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += CHUNK) out.push(arr.slice(i, i + CHUNK));
  return out;
}

async function inChunks<T, R>(ids: T[], fn: (part: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  // One row at a time: spreading a part's rows into push() passes each row as an argument, which
  // overflows the call stack once a part returns more than about a hundred thousand rows.
  for (const part of chunks(ids)) for (const row of await fn(part)) out.push(row);
  return out;
}

/** A name or department, or null when blank: an empty admin_users value must not hide the users row's. */
function filled(v: string | null | undefined): string | null {
  return v && v.trim() ? v : null;
}

export async function resolvePerson(client: Client, userId: string): Promise<{ displayName: string; email: string | null; department: string | null }> {
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await client.select({ email: u.email, display_name: u.display_name, department: u.department }).from(u).where(eq(u.id, userId)).limit(1);
  const adminRows = await client.select({ display_name: au.display_name, department: au.department }).from(au).where(eq(au.linked_cowork_user_id, userId)).limit(1);
  const email = userRows[0]?.email ?? null;
  return {
    displayName: filled(adminRows[0]?.display_name) ?? filled(userRows[0]?.display_name) ?? email ?? userId,
    email,
    department: filled(adminRows[0]?.department) ?? filled(userRows[0]?.department),
  };
}

interface SessionAcc {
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
    .from(rp).where(and(inArray(rp.session_id, part), inArray(rp.source, ['chatgpt_chat', 'chatgpt_work']))))) {
    const list = out.get(r.session_id) ?? [];
    list.push(r.source === 'chatgpt_work' ? 'work' : 'chat');
    out.set(r.session_id, list);
  }
  return out;
}

/** For a group of ChatGPT sessions: by each session's main model, the products those sessions ran in. */
function productsOf(accs: SessionAcc[]): Map<string, OpenAiProduct[]> {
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

type SessionFilter = { all: true } | { userId: string } | { sessionIds: string[] };

function newAcc(surface: ReviewSurface, sessionId: string, userId: string): SessionAcc {
  return { surface, sessionId, userId, spend: 0, priced: false, hasUnpriced: false, unpricedModels: new Set(), spendByModel: new Map(), usageByModel: new Map(), split: new SpendSplitAcc(), subagents: new Set() };
}

/** Code spend per session (priced per model). `userId` null = everyone in `sessionIds`. */
async function codeSpendBySession(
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
  const inList = (ids: string[]) => sql.join(ids.map(id => sql`${id}`), sql`, `);
  const rows = 'all' in filter
    ? await read()
    : 'userId' in filter
    ? await read(sql`m.user_id = ${filter.userId}`, sql`user_id = ${filter.userId}`)
    : await inChunks(filter.sessionIds, part => read(sql`m.session_id IN (${inList(part)})`, sql`session_id IN (${inList(part)})`));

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
async function coworkSpendBySession(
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
  const inList = (ids: string[]) => sql.join(ids.map(id => sql`${id}`), sql`, `);
  const rows = 'all' in filter
    ? await read()
    : 'userId' in filter
    ? await read(sql`m.user_id = ${filter.userId}`, sql`user_id = ${filter.userId}`)
    : await inChunks(filter.sessionIds, part => read(sql`m.session_id IN (${inList(part)})`, sql`session_id IN (${inList(part)})`));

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
async function chatgptSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number, filter: OpenAiFilter, unpriced?: Set<string>,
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
async function codexSpendBySession(
  client: Client, rates: ModelRates, start: number, end: number, filter: OpenAiFilter, unpriced?: Set<string>,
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

/** True once OpenAI's Compliance API has sent a ChatGPT cost record or a Codex turn. */
async function openaiSpendSeen(client: Client): Promise<boolean> {
  if (!(await openaiShown())) return false;
  const oc = schema.openaiCosts;
  const ct = schema.codexTurns;
  const a = await client.select({ id: oc.id }).from(oc).where(eq(oc.product, 'chatgpt')).limit(1);
  if (a.length) return true;
  return (await client.select({ id: ct.id }).from(ct).limit(1)).length > 0;
}

async function codeWorkTypes(client: Client, sessionIds: string[]): Promise<Map<string, { workType: string; tier: number }>> {
  const csc = schema.codeSessionClassifications;
  const rows = await inChunks(sessionIds, part => client
    .select({ session_id: csc.session_id, work_type: csc.work_type, tier: csc.tier })
    .from(csc)
    .where(and(inArray(csc.session_id, part), eq(csc.status, 'classified'))));
  return new Map(rows.map(r => [r.session_id, { workType: r.work_type, tier: Number(r.tier) }]));
}

async function coworkTiers(client: Client, sessionIds: string[]): Promise<Map<string, number>> {
  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;
  const rows = await inChunks(sessionIds, part => client
    .select({ session_id: cm.session_id, tier: sql<string>`MAX(${pc.tier})` })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(inArray(cm.session_id, part), eq(pc.classifier_status, 'classified')))
    .groupBy(cm.session_id));
  return new Map(rows.map(r => [r.session_id, Number(r.tier)]));
}

/** Session id → scheduled-task name, for sessions whose prompt opens `<scheduled-task name="...">`. */
async function scheduledTaskNames(client: Client, sessionIds: string[]): Promise<Map<string, string>> {
  const cm = schema.coworkMessages;
  const out = new Map<string, string>();
  for (const r of await inChunks(sessionIds, part => client
    .select({ session_id: cm.session_id, head: sql<string>`LEFT(${cm.content_full}, 300)` })
    .from(cm)
    .where(and(inArray(cm.session_id, part), inArray(cm.message_type, ['code_user_message', 'cowork_user_message']), sql`${cm.content_full} LIKE '<scheduled-task%'`)))) {
    const name = scheduledTaskName(r.head);
    if (name && r.session_id && !out.has(r.session_id)) out.set(r.session_id, name);
  }
  return out;
}

/** Group a person's month of sessions into scheduled tasks. */
function scheduledTasksFrom(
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
    .sort((a, b) => b.spendUsd - a.spendUsd);
}

async function sessionTools(client: Client, sessionIds: string[]): Promise<Map<string, { userId: string; skills: Set<string>; connectors: Set<string> }>> {
  const out = new Map<string, { userId: string; skills: Set<string>; connectors: Set<string> }>();
  const get = (sid: string, uid: string) => {
    let e = out.get(sid);
    if (!e) { e = { userId: uid, skills: new Set(), connectors: new Set() }; out.set(sid, e); }
    return e;
  };
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;
  const skills = await inChunks(sessionIds, part => client.selectDistinct({ session_id: csi.session_id, user_id: csi.user_id, name: csi.skill_name }).from(csi).where(inArray(csi.session_id, part)));
  for (const r of skills) get(r.session_id, r.user_id).skills.add(r.name);
  const conns = await inChunks(sessionIds, part => client.selectDistinct({ session_id: cmi.session_id, user_id: cmi.user_id, name: cmi.mcp_server }).from(cmi).where(inArray(cmi.session_id, part)));
  for (const r of conns) get(r.session_id, r.user_id).connectors.add(r.name);
  return out;
}

// ─── The review ──────────────────────────────────────────────────────────────

export async function buildSpendReview(
  userId: string,
  period: string,
  nowS: number = Math.floor(Date.now() / 1000),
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
  const chatgpt = await chatgptSpendBySession(client, rates, start, end, { userId }, unpriced);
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
    .from(css).where(inArray(css.session_id, part)))).map(r => [r.session_id, r]));

  const cws = schema.coworkSessionStats;
  const coworkStats = new Map((await inChunks(coworkIds, part => client
    .select({ session_id: cws.session_id, first_at: cws.first_event_at, last_at: cws.last_event_at, active_secs: cws.active_secs, actions: cws.tool_call_count, produced: cws.produced_output })
    .from(cws).where(inArray(cws.session_id, part)))).map(r => [r.session_id, r]));

  const cst = schema.chatgptSessionTime;
  const chatgptStats = new Map((await inChunks(chatgptIds, part => client
    .select({ session_id: cst.session_id, first_at: cst.first_at, last_at: cst.last_at, active_secs: cst.active_secs })
    .from(cst).where(inArray(cst.session_id, part)))).map(r => [r.session_id, r]));

  const cm = schema.coworkMessages;
  const promptCounts = new Map((await inChunks([...coworkIds, ...chatgptIds], part => client
    .select({ session_id: cm.session_id, n: sql<string>`COUNT(*)` })
    .from(cm).where(and(inArray(cm.session_id, part), eq(cm.message_type, 'cowork_user_message')))
    .groupBy(cm.session_id))).map(r => [r.session_id, Number(r.n)]));

  const outputs = new Map<string, string[]>();
  for (const r of await inChunks(coworkIds, part => client
    .selectDistinct({ session_id: cm.session_id, name: cm.output_name })
    .from(cm).where(and(inArray(cm.session_id, part), isNotNull(cm.output_name))))) {
    const list = outputs.get(r.session_id) ?? [];
    if (r.name && list.length < MAX_OUTPUTS_PER_SESSION) list.push(r.name);
    outputs.set(r.session_id, list);
  }

  const sessions: ReviewSession[] = [];
  for (const acc of [...codeAcc.values(), ...codexAcc.values()]) {
    const st = codeStats.get(acc.sessionId);
    const w = codeWork.get(acc.sessionId);
    const t = tools.get(acc.sessionId);
    sessions.push({
      surface: acc.surface, sessionId: acc.sessionId,
      startedAt: st ? Number(st.first_at) : null,
      endedAt: st ? Number(st.last_at) : null, scheduledTask: null,
      workKey: w?.workType ?? null, workLabel: workLabel(acc.surface, w?.workType ?? null, codeDefs), tier: w?.tier ?? null,
      activeSecs: st?.active_secs == null ? null : Number(st.active_secs),
      prompts: st ? Number(st.prompts) : null, actions: st ? Number(st.actions) : null,
      spendUsd: acc.priced ? acc.spend : null, hasUnpriced: acc.hasUnpriced,
      models: [...new Set([...acc.spendByModel.keys(), ...acc.usageByModel.keys()])],
      skills: t ? [...t.skills] : [], connectors: t ? [...t.connectors] : [], subagents: [...acc.subagents].sort(), outputs: [],
      commits: st ? Number(st.commits) : null, producedOutput: null,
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
  const population = await buildPopulation(client, rates, peerStart, peerEnd, kindKeys);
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
    const top = [...personSpendByModel.entries()].sort((a, b) => b[1] - a[1])[0];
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
  work.sort((a, b) => (a.workKey === null ? 1 : 0) - (b.workKey === null ? 1 : 0) || b.spendUsd - a.spendUsd);

  sessions.sort((a, b) => (b.spendUsd ?? -1) - (a.spendUsd ?? -1) || (b.startedAt ?? 0) - (a.startedAt ?? 0));

  // 4. Cost drivers across the whole month, priced models only (as FinOps).
  const allSpend = new Map<string, number>();
  const allUsage = new Map<string, TokenUsage>();
  for (const a of [...codeAcc.values(), ...coworkAcc.values(), ...chatgptAcc.values(), ...codexAcc.values()]) {
    for (const [m, v] of a.spendByModel) addNum(allSpend, m, v);
    for (const [m, u] of a.usageByModel) addUsage(allUsage, m, u);
  }
  const modelOrder = rankModelsByPrice([...allSpend.keys()], rates);
  const tokensOf = (u: TokenUsage | undefined) => u ? u.inputTokens + u.outputTokens + u.cacheCreationTokens + u.cacheReadTokens : 0;
  const spendByModelList: ModelSpend[] = modelOrder
    .map((model, i) => ({ model, tier: i + 1, spendUsd: allSpend.get(model) ?? 0, tokens: tokensOf(allUsage.get(model)) }))
    .sort((a, b) => b.spendUsd - a.spendUsd);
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
  const ranked = [...byModel.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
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

/** The work-level span and active time, from the sessions in it. */
function sessionSpan(sessions: ReviewSession[]): { activeSecs: number | null; firstAt: number | null; lastAt: number | null } {
  const measured = sessions.filter(s => s.activeSecs !== null);
  const starts = sessions.map(s => s.startedAt).filter((v): v is number => v !== null);
  const ends = sessions.map(s => s.endedAt ?? s.startedAt).filter((v): v is number => v !== null);
  return {
    activeSecs: measured.length ? measured.reduce((a, s) => a + (s.activeSecs ?? 0), 0) : null,
    firstAt: starts.length ? Math.min(...starts) : null,
    lastAt: ends.length ? Math.max(...ends) : null,
  };
}

export function suggestionKey(r: ReviewRoute): string {
  if (r.kind === 'tool') return `tool:${r.toolType}:${r.name}`;
  if (r.kind === 'context') return 'context';
  return `model:${r.direction}:${r.toModel}`;
}

function toolKey(type: 'skill' | 'connector', name: string): string {
  return `${type}\u0000${name}`;
}
function splitToolKey(key: string): ['skill' | 'connector', string] {
  const i = key.indexOf('\u0000');
  return [key.slice(0, i) as 'skill' | 'connector', key.slice(i + 1)];
}

interface PeerKind {
  users: { readonly size: number };
  sessionCount: number;
  sessionSpends: number[];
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
 * Everyone's sessions of the given kinds of work (keys `${surface}:${workKey}`)
 * in the window. Built once; `peersExcluding` then gives any person's
 * colleagues, so the index and each review work routes out the same way.
 */
async function buildPopulation(client: Client, rates: ModelRates, start: number, end: number, kindKeys: string[]): Promise<Population> {
  // Codex sessions ('codex:' ids) carry Claude Code's kinds of work and ChatGPT
  // conversations ('chatgpt:' ids) Cowork's, but each is its own population: a
  // person's ChatGPT work is compared with colleagues' ChatGPT work only.
  const wantedKinds = new Set(kindKeys);
  const kindsOf = (prefix: string) => kindKeys.filter(k => k.startsWith(`${prefix}:`)).map(k => k.slice(prefix.length + 1));
  const codeKinds = [...new Set([...kindsOf('code'), ...kindsOf('codex')])];
  const coworkKinds = [...new Set([...kindsOf('cowork'), ...kindsOf('chatgpt')])];
  const sessionKind = new Map<string, string>(); // sessionId → `${surface}:${kind}`
  const sessionTier = new Map<string, number>();

  if (codeKinds.length) {
    const csc = schema.codeSessionClassifications;
    const css = schema.codeSessionStats;
    const rows = await client
      .select({ session_id: csc.session_id, work_type: csc.work_type, tier: csc.tier })
      .from(csc)
      .innerJoin(css, eq(css.session_id, csc.session_id))
      .where(and(inArray(csc.work_type, codeKinds), eq(csc.status, 'classified'), gte(css.last_at, start), lt(css.first_at, end)));
    for (const r of rows) {
      const kind = `${r.session_id.startsWith('codex:') ? 'codex' : 'code'}:${r.work_type}`;
      if (!wantedKinds.has(kind)) continue;
      sessionKind.set(r.session_id, kind);
      sessionTier.set(r.session_id, Number(r.tier));
    }
  }

  if (coworkKinds.length) {
    // Candidate sessions carrying any of the labels, then the same per-session
    // collapse every person's own sessions go through.
    const pc = schema.pulseClassifications;
    const cm = schema.coworkMessages;
    const cand = await client
      .selectDistinct({ session_id: cm.session_id })
      .from(pc)
      .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
      .where(and(inArray(pc.task_type, coworkKinds), isNull(cm.product), gte(cm.occurred_at, start), lt(cm.occurred_at, end)));
    for (const part of chunks(cand.map(r => r.session_id))) {
      for (const [sid, kind] of await buildSessionTaskTypeMap(client, part)) {
        const key = `${sid.startsWith('chatgpt:') ? 'chatgpt' : 'cowork'}:${kind}`;
        if (wantedKinds.has(key)) sessionKind.set(sid, key);
      }
    }
  }

  const idsOf = (surface: ReviewSurface) => [...sessionKind.entries()].filter(([, k]) => k.startsWith(`${surface}:`)).map(([sid]) => sid);
  const codeIds = idsOf('code');
  const coworkIds = idsOf('cowork');
  const chatgptIds = idsOf('chatgpt');
  const codexIds = idsOf('codex');
  const accs = [
    ...(await codeSpendBySession(client, rates, start, end, { sessionIds: codeIds }, new Set())).values(),
    ...(await coworkSpendBySession(client, rates, start, end, { sessionIds: coworkIds })).values(),
    ...(chatgptIds.length ? (await chatgptSpendBySession(client, rates, start, end, { sessionIds: chatgptIds })).accs.values() : []),
    ...(codexIds.length ? (await codexSpendBySession(client, rates, start, end, { sessionIds: codexIds })).values() : []),
  ];
  const tools = await sessionTools(client, [...codeIds, ...coworkIds, ...chatgptIds, ...codexIds]);
  for (const [sid, tier] of await coworkTiers(client, [...coworkIds, ...chatgptIds])) sessionTier.set(sid, tier);
  const cws = schema.coworkSessionStats;
  const produced = new Map((await inChunks(coworkIds, part => client
    .select({ session_id: cws.session_id, produced: cws.produced_output })
    .from(cws).where(inArray(cws.session_id, part)))).map(r => [r.session_id, r.produced == null ? null : Number(r.produced) === 1]));

  const byKind = new Map<string, Map<string, UserKindShare>>();
  const toolNames = new Set<string>();
  for (const acc of accs) {
    const kind = sessionKind.get(acc.sessionId);
    if (!kind) continue;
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
      const t = u.byModel.get(main) ?? newTally();
      u.byModel.set(main, t);
      tallySession(t, { userId: acc.userId, spend: acc.priced ? acc.spend : null, produced: produced.get(acc.sessionId) ?? null, tier: sessionTier.get(acc.sessionId) ?? null });
    }
    const t = tools.get(acc.sessionId);
    if (!t) continue;
    for (const [type, names] of [['skill', t.skills], ['connector', t.connectors]] as const) {
      for (const name of names) {
        addNum(u.toolSessions, toolKey(type, name), 1);
        toolNames.add(name);
      }
    }
  }
  return { byKind, toolNames: [...toolNames] };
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

/** `all` (ascending) without one occurrence of each value in `remove`. */
function withoutValues(all: number[], remove: number[]): number[] {
  if (remove.length === 0) return all;
  const r = [...remove].sort(ascending);
  const out: number[] = [];
  let j = 0;
  for (const v of all) {
    if (j < r.length && v === r[j]) { j += 1; continue; }
    out.push(v);
  }
  return out;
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
      spends: mine ? withoutValues(e.spends, mine.spends) : e.spends,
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
    sessionSpends: u ? withoutValues(t.sessionSpends, u.sessionSpends) : t.sessionSpends,
    spendByModel, toolUsers, toolSessions, byModel, usageByModel,
  };
}

type Tools = { skills: Set<string>; connectors: Set<string> };
function emptyTools(): Tools {
  return { skills: new Set(), connectors: new Set() };
}

/**
 * The better routes for one person's kind of work, given colleagues who did
 * enough of it. Nothing on work below MIN_WORK_SHARE_FOR_ROUTES of the
 * person's spend: it cannot change where the money goes. A skill or connector
 * must be used by MIN_PEER_USERS colleagues in at least MIN_TOOL_SESSION_SHARE
 * of their sessions of that work: a habit, not an occasional reach.
 */
function routesFor(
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
  toolRoutes.sort((a, b) => b.peerUsers - a.peerUsers || b.peerSessionShare - a.peerSessionShare);
  const routes: ReviewRoute[] = toolRoutes.slice(0, MAX_TOOL_ROUTES);
  if (fit.advice) routes.push(fit.advice);
  if (fit.trial) routes.push(fit.trial);
  return { routes, models: fit.rows };
}

/** Every skill and connector each person used in the window, any kind of work. Null = everyone. */
async function toolsUsedByUser(client: Client, start: number, end: number, userIds: string[] | null): Promise<Map<string, Tools>> {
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
async function libraryEntries(client: Client, names: string[]): Promise<Map<string, { id: number; department: string | null }>> {
  const out = new Map<string, { id: number; department: string | null }>();
  if (!names.length) return out;
  const sle = schema.skillLibraryEntries;
  const rows = await inChunks(names, part => client
    .select({ id: sle.id, name: sle.name, department: sle.department })
    .from(sle).where(inArray(sle.name, part)));
  // Claimed or not, an entry has a Board page to link to.
  for (const r of rows) out.set(r.name, { id: Number(r.id), department: r.department ?? null });
  return out;
}

// ─── Index: everyone's month in one pass ─────────────────────────────────────

export interface SpendReviewPerson {
  userId: string;
  displayName: string;
  email: string | null;
  department: string | null;
  codeUsd: number;
  coworkUsd: number;
  /** ChatGPT and Codex, present when OpenAI's Compliance API is connected. */
  chatgptUsd?: number;
  codexUsd?: number;
  totalUsd: number;
  /** Last month's measured spend; null when there was none. */
  priorTotalUsd: number | null;
  /** Used Claude this month, but only on models with no price. */
  unpricedOnly: boolean;
  /** The kind of work carrying most of their spend. */
  mainWork: { label: string; surface: ReviewSurface; share: number } | null;
  /** Distinct better routes across their kinds of work (a tool suggested for two kinds counts once). */
  routeCount: number;
  /** Sessions started by a script or test harness this month (lib/pulse/code/automated-runs.ts). */
  automatedRuns: number;
  /**
   * The route the index leads with: the one with the largest estimated saving, else (none has a
   * saving) the one on the work carrying most of their spend. Null exactly when routeCount is 0.
   */
  topRoute: SpendReviewTopRoute | null;
  /** Working figures for the efficiency boards, one per vendor; removed before the index is returned. */
  _efficiency?: Record<EfficiencyVendor, EfficiencyFigures | null>;
}

/**
 * One better route, as the index lists it: what to change, the work it is for, and its
 * estimated saving. Built from the same routes the route count counts.
 */
export type SpendReviewTopRoute = (
  | { kind: 'tool'; toolType: 'skill' | 'connector'; name: string }
  | { kind: 'model'; direction: 'save' | 'step_up' | 'trial'; fromModel: string; toModel: string }
  | { kind: 'context' }
  /** A scheduled task running on a costly model; cheaperFamilies as on the person's page (e.g. ["Sonnet", "Haiku"]). */
  | { kind: 'scheduled'; name: string; fromModel: string | null; cheaperFamilies: string[] }
) & {
  /** The kind of work the route is for; for a scheduled task, the task's name. */
  workLabel: string;
  surface: ReviewSurface;
  /** That work's (or task's) share of the person's spend this month. */
  workShare: number;
  /** Estimate: this month's sessions repriced at list price (a ceiling). Null when the route has no saving figure. */
  estSavingUsd: number | null;
};

/** The route to lead with: largest estimated saving, then the bigger share of spend, then the first found. */
export { routeRank };

export function pickTopRoute(candidates: SpendReviewTopRoute[]): SpendReviewTopRoute | null {
  let best: SpendReviewTopRoute | null = null;
  for (const c of candidates) {
    if (!best) { best = c; continue; }
    const rc = routeRank(c), rb = routeRank(best);
    if (rc !== rb) { if (rc < rb) best = c; continue; }
    const a = c.estSavingUsd ?? -1;
    const b = best.estSavingUsd ?? -1;
    if (a > b || (a === b && c.workShare > best.workShare)) best = c;
  }
  return best;
}

/** A route from routesFor (or context advice) as the index lists it. */
function indexRoute(r: ReviewRoute, work: { workLabel: string; surface: ReviewSurface; workShare: number }): SpendReviewTopRoute {
  if (r.kind === 'tool') return { kind: 'tool', toolType: r.toolType, name: r.name, ...work, estSavingUsd: null };
  if (r.kind === 'context') return { kind: 'context', ...work, estSavingUsd: null };
  return { kind: 'model', direction: r.direction, fromModel: r.fromModel, toModel: r.toModel, ...work, estSavingUsd: r.estSavingUsd };
}

/** The two efficiency boards: Claude's work (Code, Cowork) and OpenAI's (ChatGPT, Codex), never mixed. */
export type EfficiencyVendor = 'claude' | 'openai';
interface EfficiencyFigures { vsColleagues: number | null; sessions: number; deepRate: number | null; peerDeepRate: number | null }

/** Which board a kind of work counts towards. */
export function efficiencyVendorOf(surface: ReviewSurface): EfficiencyVendor {
  return surface === 'chatgpt' || surface === 'codex' ? 'openai' : 'claude';
}

/**
 * One vendor's board from everyone's working figures: below colleagues, as
 * deep as them, at least EFFICIENCY_MIN_SESSIONS comparable sessions (already
 * applied), cheapest first, top EFFICIENCY_TOP.
 */
export function rankEfficiency(people: SpendReviewPerson[], vendor: EfficiencyVendor): EfficiencyEntry[] {
  return people
    .map(p => ({ p, e: p._efficiency?.[vendor] ?? null }))
    .filter((x): x is { p: SpendReviewPerson; e: EfficiencyFigures & { vsColleagues: number } } =>
      x.e != null && x.e.vsColleagues != null && x.e.vsColleagues < 1 && keepsDepth(x.e.deepRate, x.e.peerDeepRate))
    .map(({ p, e }) => ({ userId: p.userId, displayName: p.displayName, department: p.department, vsColleagues: e.vsColleagues, sessions: e.sessions, deepRate: e.deepRate, peerDeepRate: e.peerDeepRate }))
    .sort((a, b) => a.vsColleagues - b.vsColleagues)
    .slice(0, EFFICIENCY_TOP);
}

/** One row of "Most efficient this month". */
export interface EfficiencyEntry {
  userId: string;
  displayName: string;
  department: string | null;
  /** Median, across their comparable sessions, of each session's cost over colleagues' typical session for that kind of work (0.62 = 38% below). */
  vsColleagues: number;
  /** Comparable sessions behind it. */
  sessions: number;
  /** Share of those sessions at Tier 3, beside colleagues' for the same kinds of work. Null when not measured. */
  deepRate: number | null;
  peerDeepRate: number | null;
}

/** People need this many sessions in kinds of work with colleagues to compare against. */
export const EFFICIENCY_MIN_SESSIONS = 10;
/**
 * Only people whose work stayed as deep as colleagues' rank: a Tier 3 share no
 * more than this far below theirs. In Sept 2026 four of the five
 * cheapest had 0% Tier 3 against colleagues' 20-25%: cheaper because shallower.
 */
export const EFFICIENCY_MAX_DEPTH_GAP = 0.1;

export function keepsDepth(deepRate: number | null, peerDeepRate: number | null): boolean {
  if (deepRate === null || peerDeepRate === null) return false;
  return deepRate >= peerDeepRate - EFFICIENCY_MAX_DEPTH_GAP;
}
export const EFFICIENCY_TOP = 10;

interface Comparison {
  /** Per kind of work with colleagues to compare against: the person's priced session spends, and colleagues' median session spend. */
  kinds: Array<{ spends: number[]; peerMedian: number | null }>;
  sessions: number;
  tiered: number;
  deep: number;
  peerTiered: number;
  peerDeep: number;
}
function newComparison(): Comparison {
  return { kinds: [], sessions: 0, tiered: 0, deep: 0, peerTiered: 0, peerDeep: 0 };
}

/** A person's figures for one vendor's board; null below EFFICIENCY_MIN_SESSIONS comparable sessions. */
function efficiencyFigures(c: Comparison): EfficiencyFigures | null {
  if (c.sessions < EFFICIENCY_MIN_SESSIONS) return null;
  return {
    vsColleagues: efficiencyRatio(c.kinds),
    sessions: c.sessions,
    deepRate: c.tiered >= MIN_OUTCOME_SESSIONS ? c.deep / c.tiered : null,
    peerDeepRate: c.peerTiered >= MIN_OUTCOME_SESSIONS ? c.peerDeep / c.peerTiered : null,
  };
}

/**
 * How a person's session cost compares with colleagues', session by session.
 *
 * Every comparable session (a priced session of a classified kind of work that
 * enough colleagues also do: MIN_PEER_USERS people and MIN_PEER_SESSIONS
 * sessions) gives one ratio: that session's spend over colleagues' median
 * session spend for the same kind of work. The score is the median of those
 * ratios, across all the person's kinds of work on one vendor:
 *
 *   vsColleagues = median over sessions s of ( spend(s) / peerMedian(kind of s) )
 *
 * Comparing like with like: a person doing bigger kinds of work is compared
 * with colleagues doing those kinds, not with everyone. Pooling sessions keeps
 * people whose work is spread over many kinds, each with only a session or
 * two, and the median keeps one unusually dear or cheap session from moving
 * the score. Kinds whose colleagues' median is missing or zero are skipped.
 * Null with nothing comparable.
 */
export function efficiencyRatio(kinds: Array<{ spends: number[]; peerMedian: number | null }>): number | null {
  const ratios: number[] = [];
  for (const k of kinds) {
    if (k.peerMedian === null || k.peerMedian <= 0) continue;
    for (const spend of k.spends) ratios.push(spend / k.peerMedian);
  }
  return median(ratios);
}

/** How far people got towards one vendor's board, so an empty board can say why. */
export interface EfficiencyReach {
  /** People with at least one comparable session on this vendor's work. */
  compared: number;
  /** The most comparable sessions any one person had. */
  mostSessions: number;
  /** People with at least `minSessions` comparable sessions... */
  enough: number;
  /** ...and of those, people whose sessions cost less than colleagues' (before the depth rule). */
  cheaper: number;
  /** EFFICIENCY_MIN_SESSIONS. */
  minSessions: number;
}

function newReach(): EfficiencyReach {
  return { compared: 0, mostSessions: 0, enough: 0, cheaper: 0, minSessions: EFFICIENCY_MIN_SESSIONS };
}

function addReach(r: EfficiencyReach, c: Comparison, f: EfficiencyFigures | null): void {
  if (c.sessions === 0) return;
  r.compared += 1;
  r.mostSessions = Math.max(r.mostSessions, c.sessions);
  if (!f) return;
  r.enough += 1;
  if (f.vsColleagues !== null && f.vsColleagues < 1) r.cheaper += 1;
}

export interface SpendReviewIndex {
  period: string;
  /** The OpenAI Compliance API has sent ChatGPT or Codex spend (FinOps's Claude / OpenAI split exists). */
  openai: boolean;
  people: SpendReviewPerson[];
  /**
   * Most efficient this month on Claude's work (Code and Cowork only): lowest
   * cost against colleagues for the same work, with results beside it.
   */
  efficiency: EfficiencyEntry[];
  /** The same board on OpenAI's work (ChatGPT and Codex only). Empty while ChatGPT and Codex are hidden. */
  efficiencyOpenai: EfficiencyEntry[];
  unpricedModels: string[];
  summary: {
    totalUsd: number;
    priorTotalUsd: number | null;
    /** Claude / OpenAI split of totalUsd: FinOps's own. Present only with that split (ChatGPT and Codex connected and shown). */
    vendors?: { claudeUsd: number; openaiUsd: number };
    /**
     * Last month's split, beside vendors. A month with no split (frozen
     * before ChatGPT and Codex, or with no OpenAI spend) counts as all Claude.
     * Null when last month had no spend.
     */
    priorVendors?: { claudeUsd: number; openaiUsd: number } | null;
    people: number;
    /** Fewest people whose spend makes up half the total; null below four people. */
    halfSpendPeople: number | null;
    topWork: { label: string; surface: ReviewSurface; share: number }[];
    peopleWithRoutes: number;
    /** Share of the month's list-price cost that is Claude re-reading earlier conversation, across everyone (Claude only). */
    orgRereadShare: number | null;
    /**
     * How far people got towards each efficiency board this month, so an empty
     * board can say why. OpenAI's is null while ChatGPT and Codex are hidden.
     * Absent from indexes cached before it existed.
     */
    efficiencyReach?: { claude: EfficiencyReach; openai: EfficiencyReach | null };
  };
}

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
  /** The ChatGPT sessions, to tell where they ran (the Chat tab or ChatGPT Work). */
  accs: SessionAcc[];
}

/**
 * Everyone with Code or Cowork activity in the month, highest spend first.
 * Totals are FinOps's own chargeback figures. Main kind of work and the route
 * count use the same session grouping and the same `routesFor` as a person's
 * review, worked out for everyone in one pass rather than one review each.
 */
export async function buildSpendReviewIndex(period: string, nowS: number = Math.floor(Date.now() / 1000)): Promise<SpendReviewIndex> {
  const client = await getTypedClient();
  const codeDefs = await loadCodeDefs();
  const rates = await getCodeModelRates();
  const { start, end } = monthBounds(period);

  const report = await buildChargeback(period, nowS);
  let prior: Awaited<ReturnType<typeof buildChargeback>> | null = null;
  try { prior = await buildChargeback(priorPeriod(period), nowS); } catch { prior = null; }
  const priorByUser = new Map<string, number>();
  // A person who moved department has a part in each department's list: merged back into one (mergeUsersById).
  for (const u of prior ? mergeUsersById([...prior.costCentres.flatMap(c => c.users), ...prior.unallocated.users]) : []) priorByUser.set(u.userId, u.totalUsd);

  const tokenSum = (t: { input: number; output: number; cacheWrite: number; cacheRead: number }) => t.input + t.output + t.cacheWrite + t.cacheRead;
  const users = mergeUsersById([...report.costCentres.flatMap(c => c.users), ...report.unallocated.users])
    .filter(u => u.userId !== '__null_user__' && (u.totalUsd > 0 || tokenSum(u.tokens) > 0));

  // Every session this month, grouped per person by kind of work.
  const codeAcc = await codeSpendBySession(client, rates, start, end, { all: true }, new Set());
  const coworkAcc = await coworkSpendBySession(client, rates, start, end, { all: true });
  const chatgptAcc = (await chatgptSpendBySession(client, rates, start, end, { all: true })).accs;
  const codexAcc = await codexSpendBySession(client, rates, start, end, { all: true });
  const codeWork = await codeWorkTypes(client, [...codeAcc.keys(), ...codexAcc.keys()]);
  const coworkIds = [...coworkAcc.keys()];
  const coworkWork = new Map<string, string>();
  for (const part of chunks([...coworkIds, ...chatgptAcc.keys()])) for (const [k, v] of await buildSessionTaskTypeMap(client, part)) coworkWork.set(k, v);
  const coworkTier = await coworkTiers(client, [...coworkIds, ...chatgptAcc.keys()]);
  const cws = schema.coworkSessionStats;
  const produced = new Map((await inChunks(coworkIds, part => client
    .select({ session_id: cws.session_id, produced: cws.produced_output })
    .from(cws).where(inArray(cws.session_id, part)))).map(r => [r.session_id, r.produced == null ? null : Number(r.produced) === 1]));

  const kindsByUser = new Map<string, Map<string, PersonKind>>();
  const orgUsage = new Map<string, TokenUsage>();
  const orgKindSpend = new Map<string, number>();
  let orgSessionSpend = 0;
  const addSession = (acc: SessionAcc, workKey: string | null, tier: number | null, prod: boolean | null) => {
    const key = `${acc.surface}:${workKey ?? 'unclassified'}`;
    const kinds = kindsByUser.get(acc.userId) ?? new Map<string, PersonKind>();
    kindsByUser.set(acc.userId, kinds);
    const k: PersonKind = kinds.get(key) ?? { surface: acc.surface, workKey, spend: 0, usageByModel: new Map(), byModel: new Map(), accs: [] };
    kinds.set(key, k);
    k.spend += acc.spend;
    if (acc.openaiProducts?.length) k.accs.push(acc);
    for (const [m, u] of acc.usageByModel) { addUsage(k.usageByModel, m, u); if (!(acc.surface === 'chatgpt' || acc.surface === 'codex')) addUsage(orgUsage, m, u); }
    const main = mainModel(acc.spendByModel);
    if (main) {
      const t = k.byModel.get(main) ?? newTally();
      k.byModel.set(main, t);
      tallySession(t, { userId: acc.userId, spend: acc.priced ? acc.spend : null, produced: prod, tier });
    }
    if (workKey) addNum(orgKindSpend, key, acc.spend);
    orgSessionSpend += acc.spend;
  };
  const automatedByUser = new Map<string, number>();
  for (const acc of [...codeAcc.values(), ...codexAcc.values()]) {
    const w = codeWork.get(acc.sessionId);
    if (w?.workType === AUTOMATED_WORK_TYPE) automatedByUser.set(acc.userId, (automatedByUser.get(acc.userId) ?? 0) + 1);
    addSession(acc, w?.workType ?? null, w?.tier ?? null, null);
  }
  for (const acc of coworkAcc.values()) addSession(acc, coworkWork.get(acc.sessionId) ?? null, coworkTier.get(acc.sessionId) ?? null, produced.get(acc.sessionId) ?? null);
  for (const acc of chatgptAcc.values()) addSession(acc, coworkWork.get(acc.sessionId) ?? null, coworkTier.get(acc.sessionId) ?? null, null);

  // Colleagues, once for everyone.
  const peerEnd = Math.min(end, nowS);
  const peerStart = peerEnd - PEER_WINDOW_DAYS * 86400;
  const kindKeys = [...orgKindSpend.keys()];
  const population = await buildPopulation(client, rates, peerStart, peerEnd, kindKeys);
  const toolsByUser = await toolsUsedByUser(client, peerStart, peerEnd, null);
  const library = await libraryEntries(client, population.toolNames);
  const peopleInfo = await peopleById(client, users.map(u => u.userId));
  const allTaskNames = await scheduledTaskNames(client, [...codeAcc.keys(), ...coworkAcc.keys()]);
  const accsByUser = new Map<string, SessionAcc[]>();
  for (const a of [...codeAcc.values(), ...coworkAcc.values()]) {
    if (!allTaskNames.has(a.sessionId)) continue;
    const list = accsByUser.get(a.userId) ?? [];
    list.push(a);
    accsByUser.set(a.userId, list);
  }

  const reach = { claude: newReach(), openai: newReach() };
  const people: SpendReviewPerson[] = users.map(u => {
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
    for (const [key, k] of kinds) {
      if (!k.workKey) continue;
      const share = personTotal > 0 ? k.spend / personTotal : 0;
      if (k.spend > 0 && (!mainWork || share > mainWork.share)) mainWork = { label: workLabel(k.surface, k.workKey, codeDefs), surface: k.surface, share };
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
      for (const r of routesFor({ share, spendUsd: k.spend, surface: k.surface, byModel: k.byModel, usageByModel: k.usageByModel, products: productsOf(k.accs) }, p, toolsByUser.get(u.userId) ?? emptyTools(), library, department, rates).routes) {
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
  });
  people.sort((a, b) => b.totalUsd - a.totalUsd);
  const efficiency = rankEfficiency(people, 'claude');
  // ChatGPT and Codex hidden (the OpenAI panel): no OpenAI board, as every other OpenAI figure.
  const openaiOn = await openaiShown();
  const efficiencyOpenai = openaiOn ? rankEfficiency(people, 'openai') : [];
  for (const p of people) delete p._efficiency;

  const topWork = [...orgKindSpend.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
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
    unpricedModels: report.unpricedModels,
    summary: {
      totalUsd: report.grandTotalUsd,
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

/** Name, email and department for many users (admin_users wins, as elsewhere). */
export async function peopleById(client: Client, ids: string[]): Promise<Map<string, { displayName: string; email: string | null; department: string | null }>> {
  const out = new Map<string, { displayName: string; email: string | null; department: string | null }>();
  if (!ids.length) return out;
  const u = schema.users;
  const au = schema.adminUsers;
  const userRows = await inChunks(ids, part => client.select({ id: u.id, email: u.email, display_name: u.display_name, department: u.department }).from(u).where(inArray(u.id, part)));
  const adminRows = await inChunks(ids, part => client.select({ linked: au.linked_cowork_user_id, display_name: au.display_name, department: au.department }).from(au).where(inArray(au.linked_cowork_user_id, part)));
  const admin = new Map(adminRows.filter(r => r.linked).map(r => [r.linked!, r]));
  for (const r of userRows) {
    const a = admin.get(r.id);
    out.set(r.id, { displayName: filled(a?.display_name) ?? filled(r.display_name) ?? r.email ?? r.id, email: r.email ?? null, department: filled(a?.department) ?? filled(r.department) });
  }
  return out;
}

/** CCC user ids by lower-cased email, for joining Anthropic's members. */
export async function userIdsByEmail(emails: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set(emails.map(e => e.toLowerCase()))];
  if (!wanted.length) return out;
  const client = await getTypedClient();
  const u = schema.users;
  const rows = await inChunks(wanted, part => client.select({ id: u.id, email: u.email }).from(u).where(inArray(sql`lower(${u.email})`, part)).orderBy(bestRecordFirst()));
  for (const r of rows) if (r.email && !out.has(r.email.toLowerCase())) out.set(r.email.toLowerCase(), r.id);
  return out;
}
