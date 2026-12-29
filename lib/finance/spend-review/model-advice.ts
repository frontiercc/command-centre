// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Which model suits a kind of work, and when long conversations drive its cost.
import type { ModelRates, TokenUsage } from '@/lib/pulse/code/rates';
import { rankModelsByPrice, estimateCeilingUsd, modelPrice } from '@/lib/finance/model-tiering';
import { normalizeModelId, OPENAI_SPECIALIST_MODELS, openaiModelOffered, type OpenAiProduct } from '@/lib/pulse/code/rates';
import type { LongPrompts } from '@/lib/finance/spend-review-format';
import { MIN_PEER_USERS, MIN_PEER_SESSIONS } from '@/lib/finance/spend-review/limits';
import type { ReviewSurface, ModelFigures, ModelFitRow, ModelAdvice, ContextAdvice } from '@/lib/finance/spend-review/types';
import { median, bySpend, type ModelTally, type TallyLike } from '@/lib/finance/spend-review/tally';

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

/**
 * Claude Haiku 5.5 costs five times as much on prompts over 100,000 tokens (published pricing). Spend
 * is priced at the usual rate; advice towards it says so, and uses the higher rate for work that
 * mostly re-reads long conversations, so a saving is never worked out as if its prompts were short.
 */
const LONG_PROMPT_TIMES = 5;
const chargesMoreForLongPrompts = (model: string) => /^claude-haiku-5-5(-\d{8})?$/.test(normalizeModelId(model));
function atLongPromptRates(rates: ModelRates): ModelRates {
  return Object.fromEntries(Object.entries(rates).map(([m, r]) => [m, !chargesMoreForLongPrompts(m) ? r : {
    in: r.in * LONG_PROMPT_TIMES, out: r.out * LONG_PROMPT_TIMES,
    cacheWrite: r.cacheWrite * LONG_PROMPT_TIMES, cacheRead: r.cacheRead * LONG_PROMPT_TIMES,
  }]));
}

/**
 * What moving this usage off `current` would cost: the usual rates, but Haiku 5.5's long-prompt rate
 * where the usage mostly re-reads earlier conversation. `longPrompts` is the note a suggested model needs.
 */
export function movePricing(current: string, usage: TokenUsage | undefined, rates: ModelRates): {
  rates: ModelRates; longPrompts: (toModel: string) => { longPrompts?: LongPrompts };
} {
  const long = !!usage && !chargesMoreForLongPrompts(current)
    && (rereadShare(new Map([[current, usage]]), rates) ?? 0) >= REREAD_SHARE_MIN;
  return {
    rates: long ? atLongPromptRates(rates) : rates,
    longPrompts: m => (chargesMoreForLongPrompts(m) ? { longPrompts: long ? 'priced' : 'noted' } : {}),
  };
}

/**
 * Whether the price list has a clearly cheaper model (SAVE_MAX_COST_RATIO) from the same vendor for
 * everyday work: a research, law or cyber model never counts.
 */
export function cheaperModelExists(model: string, rates: ModelRates): boolean {
  const priceOf = (m: string) => { const r = rates[m] ?? rates[normalizeModelId(m)]; return r ? modelPrice(r) : null; };
  const price = priceOf(model);
  if (price === null) return false;
  return Object.keys(rates).some(m => modelVendor(m) === modelVendor(model) && !OPENAI_SPECIALIST_MODELS.has(m)
    && priceOf(m)! > 0 && priceOf(m)! <= price * SAVE_MAX_COST_RATIO);
}

export function savingWorthIt(saving: number | null, workSpendUsd: number | null): boolean {
  if (saving === null || saving < MIN_SAVE_FLOOR_USD) return false;
  return saving >= MIN_SAVE_USD || (workSpendUsd !== null && workSpendUsd > 0 && saving >= workSpendUsd * MIN_SAVE_SHARE);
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
  // By name first, so models at the same price are always in the same order.
  const named = [...models].sort();
  const ordered = rankModelsByPrice(named, rates);
  for (const m of named) if (!ordered.includes(m)) ordered.push(m); // unpriced last
  const rows: ModelFitRow[] = ordered.map(model => ({
    model,
    spendUsd: 0,
    spendShare: 0,
    you: you.has(model) ? figures(you.get(model)!) : null,
    colleagues: qualifies(colleagues.get(model)) ? figures(colleagues.get(model)!) : null,
  }));

  // As many sessions on two models: the one that cost more, then by name, so the advice is steady.
  const spent = (t: ModelTally) => t.spends.reduce((a, v) => a + v, 0);
  const current = [...you.entries()].sort((a, b) => b[1].sessions - a[1].sessions || bySpend(spent(a[1]), spent(b[1])) || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  // No advice from an unpriced current model: its cost cannot be compared.
  if (!current || rankModelsByPrice([current], rates).length === 0) return { rows, advice: null, trial: null };
  const baseRow = rows.find(r => r.model === current)!;
  // Colleagues' figures for the current model only when there are enough of them; else the person's own.
  const baseColleagues = baseRow.colleagues && (colleagues.get(current)?.sessions ?? 0) >= MIN_ADVICE_SESSIONS ? baseRow.colleagues : null;
  const base = baseColleagues ?? baseRow.you!;
  const basis: 'colleagues' | 'you' = baseColleagues ? 'colleagues' : 'you';
  const preferred: Array<'produced' | 'deep'> = surface === 'cowork' ? ['produced', 'deep'] : ['deep'];

  const usage = personUsageByModel.get(current);
  const { rates: moveRates, longPrompts } = movePricing(current, usage, rates);
  const price = (m: string) => { const r = moveRates[m] ?? moveRates[normalizeModelId(m)]; return r ? modelPrice(r) : null; };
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
  const savingTo = (m: string) => usage ? estimateCeilingUsd(usage, current, m, moveRates) : null;
  const sessionsOn = (m: string) => colleagues.get(m)?.sessions ?? 0;

  /** Equally good suggestions: the one more colleague sessions stand behind, then by name. */
  const settle = (a: string, b: string) => sessionsOn(b) - sessionsOn(a) || (a < b ? -1 : 1);

  const savingShare = (v: number | null) => (v !== null && workSpendUsd && workSpendUsd > 0 ? v / workSpendUsd : null);

  // Save: clearly cheaper per token (list price, so session size does not
  // decide it), outcomes no more than SAVE_MAX_OUTCOME_DROP worse, worth it on
  // this person's own usage. Biggest saving first.
  const cheaper = candidates
    .filter(r => price(r.model)! <= currentPrice * SAVE_MAX_COST_RATIO)
    .map(r => ({ r, saving: savingTo(r.model) }))
    .sort((x, y) => bySpend(x.saving ?? 0, y.saving ?? 0) || settle(x.r.model, y.r.model));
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
      estSavingUsd: saving, priceRatio: price(r.model)! / currentPrice, savingShare: savingShare(saving), ...longPrompts(r.model),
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
      .sort((a, b) => outcomeRate(b.colleagues!, metric)! - outcomeRate(a.colleagues!, metric)! || settle(a.model, b.model));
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
        estSavingUsd: pick.saving, priceRatio: price(pick.m)! / currentPrice, savingShare: savingShare(pick.saving), ...longPrompts(pick.m),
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
  for (const m of [...[...spendByModel.keys()].sort(), ...[...unpricedModels].sort()]) {
    if (!out.some(r => r.model === m)) out.push({ model: m, spendUsd: 0, spendShare: 0, you: null, colleagues: null });
  }
  for (const r of out) {
    const v = spendByModel.get(r.model);
    // Used but never priced: say so, never $0.
    r.spendUsd = v === undefined && unpricedModels.has(r.model) ? null : v ?? 0;
    r.spendShare = workSpend > 0 && r.spendUsd !== null ? r.spendUsd / workSpend : 0;
  }
  // Equal spend (models only colleagues used have none) keeps the order given: dearest first.
  return out.sort((a, b) => bySpend(a.spendUsd ?? -1, b.spendUsd ?? -1));
}
