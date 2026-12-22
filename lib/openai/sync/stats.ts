// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What the sync reads, its limits, and the counts one run returns.
import type { OpenAiEventType } from '../client';
import type { OpenAiSource } from '../sources';

/** Log types the sync reads. COSTS is listed by organisation, the rest by workspace. */
export const SYNCED_TYPES: OpenAiEventType[] = ['CONVERSATION_MESSAGE', 'CODEX_LOG', 'CODEX_TURN', 'COSTS'];

/**
 * Downloads are paced so one run stays under OpenAI's 100 requests a minute
 * on the download route (~92 a minute), and capped per run so a first
 * backfill spreads over several runs instead of one very long one.
 */
export const MIN_DOWNLOAD_GAP_MS = 650;
export const DEFAULT_FILES_PER_RUN = 300;
/** OpenAI keeps export files for 30 days, so a first run never looks further back. */
export const MAX_BACKFILL_DAYS = 30;

export interface OpenAiSyncStats {
  files: number;
  records: number;
  prompts: Record<OpenAiSource, number>;
  /** Records already stored (OpenAI delivers at least once). */
  repeats: number;
  /** ChatGPT Work prompts seen again in the Codex log and skipped. */
  workInCodexLog: number;
  /** Records with no single plain email, so no person to attach them to. */
  noPerson: number;
  /** Records older than the backfill or retention window. */
  tooOld: number;
  /** Records for people on the exclusion list (Admin → Ingestion), dropped unstored. */
  excluded: number;
  /** Skill uses (ChatGPT) and connector calls (Codex, ChatGPT Work) stored. */
  skillUses: number;
  connectorCalls: number;
  /** Spend records stored: ChatGPT replies, Codex turns and hourly costs. */
  replies: number;
  codexTurns: number;
  costRecords: number;
  /** Codex tool calls stored (Developer Pulse's actions, failures and commits). */
  codexActions: number;
  /** ChatGPT and Codex reply openings kept on their prompts (first 50 words). */
  replyOpenings: number;
  badLines: number;
  errors: string[];
  /**
   * The key was removed or replaced while this run was going: it stopped
   * before the next file and kept no sync position, so Remove leaves nothing
   * behind and a new key starts again.
   */
  keyChanged?: boolean;
}

export function emptyStats(): OpenAiSyncStats {
  return {
    files: 0, records: 0, prompts: { chatgpt_chat: 0, chatgpt_work: 0, codex: 0 },
    repeats: 0, workInCodexLog: 0, noPerson: 0, tooOld: 0, excluded: 0, skillUses: 0, connectorCalls: 0,
    replies: 0, codexTurns: 0, costRecords: 0, codexActions: 0, replyOpenings: 0, badLines: 0, errors: [],
  };
}
