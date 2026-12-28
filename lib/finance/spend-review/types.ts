// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The shapes of one person's review: sessions, kinds of work, models and suggestions.
import type { LongPrompts } from '@/lib/finance/spend-review-format';
import { computeCostByType, computeCacheEfficiency, type ModelSpend } from '@/lib/finance/model-efficiency';
import type { SpendSplit } from '@/lib/finance/where-money-went';

/** Claude Code, Claude Cowork, and, with OpenAI's Compliance API connected, ChatGPT and Codex. */
export type ReviewSurface = 'code' | 'cowork' | 'chatgpt' | 'codex';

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
  /** Products they used where nothing had a price: "not priced", never $0. */
  notPriced: ReviewSurface[];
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

export interface ModelFigures {
  sessions: number;
  people: number;
  typicalSessionUsd: number | null;
  /** Share of sessions that produced a file (Cowork). Null below MIN_OUTCOME_SESSIONS measured. */
  producedRate: number | null;
  /** Share of sessions at Tier 3. Null below MIN_OUTCOME_SESSIONS tiered. */
  deepRate: number | null;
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
  /** Only on advice towards Claude Haiku 5.5, whose long prompts cost five times as much. */
  longPrompts?: LongPrompts;
};

/** Long conversations: most of the cost is re-reading earlier conversation (cache reads), which no model choice removes. */
export type ContextAdvice = { kind: 'context'; rereadShare: number; peerRereadShare: number };
