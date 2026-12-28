// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The data one person's spend review page reads.
import type { LongPrompts, SpendReviewSurface } from '@/lib/finance/spend-review-format';
import type { CostDriverFigures } from '@/components/finance/ModelEfficiencySection';
import type { LimitsStatus } from '@/components/spend-review/shared';
import type { OfficeSpendData } from '@/components/finance/OfficeSpendPanel';
import type { SpendSplit } from '@/lib/finance/where-money-went';
import type { TierNames } from '@/lib/pulse/tier-names';

export type Surface = SpendReviewSurface;

export interface Session {
  surface: Surface;
  sessionId: string;
  startedAt: number | null;
  endedAt: number | null;
  scheduledTask: string | null;
  workKey: string | null;
  workLabel: string | null;
  tier: number | null;
  activeSecs: number | null;
  prompts: number | null;
  actions: number | null;
  spendUsd: number | null;
  hasUnpriced: boolean;
  models: string[];
  skills: string[];
  connectors: string[];
  subagents: string[];
  outputs: string[];
  commits: number | null;
  producedOutput: boolean | null;
}

export type Route =
  | { kind: 'tool'; toolType: 'skill' | 'connector'; name: string; peerUsers: number; peerSessionShare: number; libraryEntryId: number | null }
  | ModelAdvice
  | { kind: 'context'; rereadShare: number; peerRereadShare: number };

interface ModelFigures { sessions: number; people: number; typicalSessionUsd: number | null; producedRate: number | null; deepRate: number | null }
export interface ModelFitRow { model: string; spendUsd: number | null; spendShare: number; you: ModelFigures | null; colleagues: ModelFigures | null }
export interface ModelAdvice {
  kind: 'model';
  direction: 'save' | 'step_up' | 'trial';
  fromModel: string;
  toModel: string;
  metric: 'produced' | 'deep' | null;
  from: { typicalSessionUsd: number | null; rate: number | null; basis: 'colleagues' | 'you' };
  to: { typicalSessionUsd: number | null; rate: number | null; people: number; sessions: number };
  estSavingUsd: number | null;
  priceRatio: number;
  savingShare: number | null;
  longPrompts?: LongPrompts;
}

export interface WorkRow {
  key: string;
  surface: Surface;
  workKey: string | null;
  label: string;
  definition: string | null;
  spendUsd: number;
  share: number;
  sessions: number;
  activeSecs: number | null;
  firstAt: number | null;
  lastAt: number | null;
  typicalSessionUsd: number | null;
  peer: { users: number; sessions: number; typicalSessionUsd: number | null } | null;
  produced: { measured: number; produced: number } | null;
  commits: number | null;
  deepSessions: number;
  topModel: { model: string; share: number } | null;
  routes: Route[];
  models: ModelFitRow[];
  split: SpendSplit;
}

export interface ScheduledTask {
  name: string;
  surface: Surface;
  runs: number;
  days: number;
  spendUsd: number;
  mainModel: string | null;
  costlyShare: number;
  costlyModel: string | null;
  cheaperFamilies: string[];
}

interface LimitRow { period: string; limit: number | null; spend: number; currency: string; source: string; shareUsed: number | null }

export interface Review {
  userId: string;
  displayName: string;
  email: string | null;
  department: string | null;
  /** The months the picker offers, newest first. */
  months?: string[];
  period: string;
  isCurrentMonth: boolean;
  updatedAt?: number;
  /** chatgptUsd includes chatgptUnmatchedUsd. The OpenAI fields are absent on a hub without them. */
  totals: { totalUsd: number; codeUsd: number; coworkUsd: number; chatgptUsd?: number; codexUsd?: number; chatgptUnmatchedUsd?: number; sessions: number };
  /** ChatGPT or Codex spend has arrived from OpenAI's Compliance API. */
  openai?: boolean;
  unpricedModels: string[];
  /** Products they used where nothing had a price. Absent from reviews kept by an earlier version. */
  notPriced?: Surface[];
  work: WorkRow[];
  sessions: Session[];
  sessionsTotal: number;
  scheduledTasks: ScheduledTask[];
  peerWindowDays: number;
  modelEfficiency: CostDriverFigures;
  anthropic: { status: LimitsStatus; fetchedAt: number | null; matched: boolean; limit: LimitRow | null; pendingRequestAt: string | null };
  nearLimitShare: number;
  canSeePrompts: boolean;
  /** Whether the viewer's role has the Spend Review list, for the link back to it. */
  canSeeIndex?: boolean;
  /** Claude in Office, estimated from tokens, kept out of every figure above. null without Office activity. */
  office?: OfficeSpendData | null;
  /** Admin → Work Pulse "Show Claude in Office and Google": off hides the panel. */
  officeShown?: boolean;
  /** The organisation's depth tier names: Work Pulse's (Cowork, ChatGPT) and Code's (Code, Codex). */
  tierNames?: { cowork: TierNames; code: TierNames };
}
