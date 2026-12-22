// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// OpenAI sync: reads the ChatGPT and Codex export files and stores each
// person's prompts where the matching Claude prompts already live, so every
// page that reads them works unchanged:
//
//   ChatGPT Chat and Work user messages → cowork_messages, surface 'cowork',
//     message_type 'cowork_user_message', one session per conversation,
//     source 'chatgpt_chat' / 'chatgpt_work'
//   Codex PROMPT_SENT                    → cowork_messages, surface 'code',
//     message_type 'code_user_message', one session per Codex session,
//     source 'codex'
//
// Two kinds of activity are kept beside the prompts, for Top skills and Top
// connectors (no text is stored):
//   ChatGPT assistant messages' skills_used_names → cowork_skill_invocations
//   Codex APP_MCP_CALL                            → cowork_mcp_invocations
//     (a CODEX_WORK_* app's call is ChatGPT Work's, as for prompts)
//
// Prompts are checked for personal data and risky intent exactly as the OTel
// receivers check Claude prompts, and alert once, on the first insert.
//
// Spend is kept apart from Claude's spend, so no page shows it under a Claude
// label (migration 0043):
//   COSTS (organisation route)            → openai_costs, one row per person,
//     model, product and app per hour
//   ChatGPT assistant messages             → openai_replies, model and time
//     only, to share each hourly cost across that hour's conversations
//   CODEX_TURN                             → codex_turns, tokens to price from
//     the rates table, with OpenAI's own estimate beside them
// Reply TEXT is never stored.
//
// Codex tool calls (TOOL_CALL_COMPLETED / TOOL_CALL_FAILED) → codex_actions,
// one row each with whether it failed and whether it was a `git commit`, for
// Developer Pulse. The command is read to spot a commit and never stored.
//
// ChatGPT Work also appears in CODEX_LOG with a CODEX_WORK_* app, carrying the
// same prompt. Work is taken from CONVERSATION_MESSAGE only, so those Codex
// log records are skipped rather than stored twice.
//
// Files are walked oldest first per log type from a saved cursor (the last
// file's end_time). The cursor moves only after a file is fully stored, so a
// failure retries that file next run. Delivery is at least once: every row id
// is derived from OpenAI's own ids, so a repeated event is a no-op.
//
// The steps live in lib/openai/sync/: records and interpret* decide what a record
// becomes, store-* write it. This file holds the run itself.
import { syncErrorText } from '@/lib/db/bad-record';
import { getTypedClient } from '@/lib/db/client';
import { getConfigValue, setConfigValue, deleteConfigValues } from '@/lib/config';
import { listLogFiles, downloadLogFile, parseJsonl, type LogScope, type OpenAiEventType } from './client';
import { noteFirstTelemetry } from '@/lib/setup/first-telemetry';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';
import { type OpenAiSyncStats, emptyStats, MAX_BACKFILL_DAYS, MIN_DOWNLOAD_GAP_MS, DEFAULT_FILES_PER_RUN, SYNCED_TYPES } from './sync/stats';
import { storeFile, raiseAlerts } from './sync/store-file';

export * from './sync/stats';
export * from './sync/interpret';
export * from './sync/interpret-spend';

function readCursors(raw: string): Partial<Record<OpenAiEventType, string>> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

const daysSetting = (raw: string, fallback: number): number => {
  const n = parseInt(raw || '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export interface RunOptions {
  /** Gap between downloads; tests pass 0. */
  downloadGapMs?: number;
  filesPerRun?: number;
}

/**
 * One sync run over every log type in SYNCED_TYPES. Each type walks forward
 * from its own cursor; a failure stops that type for this run with its cursor
 * where it was, and the next type still runs.
 */
export async function runOpenAiSync(opts: RunOptions = {}): Promise<OpenAiSyncStats> {
  const stats = emptyStats();
  const apiKey = await getConfigValue('openaiAdminApiKey');
  const workspaceId = (await getConfigValue('openaiWorkspaceId')).trim();
  if (!apiKey || !workspaceId) return stats;

  const client = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  const backfillDays = Math.min(daysSetting(await getConfigValue('openaiBackfillDays'), MAX_BACKFILL_DAYS), MAX_BACKFILL_DAYS);
  // Never bring back what retention has already deleted: the floor is the
  // narrower of the backfill window and each surface's retention window.
  const coworkRetention = daysSetting(await getConfigValue('retentionCoworkDays'), 90);
  const codeRetention = daysSetting(await getConfigValue('retentionCodeDays'), 90);
  const floors = {
    cowork: nowS - Math.min(backfillDays, coworkRetention) * 86400,
    code: nowS - Math.min(backfillDays, codeRetention) * 86400,
  };
  const firstAfter = new Date((nowS - backfillDays * 86400) * 1000).toISOString();
  const gap = opts.downloadGapMs ?? MIN_DOWNLOAD_GAP_MS;
  let budget = opts.filesPerRun ?? DEFAULT_FILES_PER_RUN;
  const cursors = readCursors(await getConfigValue('openaiSyncCursors'));
  const organizationId = (await getConfigValue('openaiOrganizationId')).trim();
  // COSTS is listed by organisation; without an organisation id it is skipped.
  const types = SYNCED_TYPES.filter((t) => t !== 'COSTS' || organizationId);
  const scopeFor = (t: OpenAiEventType): LogScope =>
    t === 'COSTS' ? { kind: 'organization', id: organizationId } : { kind: 'workspace', id: workspaceId };
  const userCache = new Map<string, string>();
  const excluded = await loadExcludedEmails();

  // A run can take minutes, so Remove (or a new key) is honoured between files.
  const keyStillSet = async () => (await getConfigValue('openaiAdminApiKey')) === apiKey;

  types: for (const [index, eventType] of types.entries()) {
    const scope = scopeFor(eventType);
    // Each type gets a fair share of what is left, so a long backfill of one
    // log never holds the others back; a type that needs less leaves the rest
    // to the types after it.
    let share = Math.ceil(budget / (types.length - index));
    let after = cursors[eventType] || firstAfter;
    try {
      while (share > 0) {
        const page = await listLogFiles(apiKey, scope, eventType, after, Math.min(100, share));
        if (page.data.length === 0) break;
        for (const file of page.data) {
          if (share <= 0) break;
          if (stats.files > 0 && gap > 0) await new Promise(r => setTimeout(r, gap));
          if (!(await keyStillSet())) { stats.keyChanged = true; break types; }
          const text = await downloadLogFile(apiKey, scope, file.id);
          const { records, badLines } = parseJsonl(text);
          stats.badLines += badLines;
          const alerts = await storeFile(client, records, floors, stats, userCache, excluded);
          stats.files++;
          budget--;
          share--;
          after = file.end_time;
          raiseAlerts(alerts);
          if (!(await keyStillSet())) { stats.keyChanged = true; break types; }
          cursors[eventType] = after;
          await setConfigValue('openaiSyncCursors', JSON.stringify(cursors));
          // Remove can land between that check and the save. If the key has gone, take the
          // position back out, so a key added later starts again. A new key keeps it, as on save.
          if (!(await keyStillSet())) {
            if (!(await getConfigValue('openaiAdminApiKey'))) await deleteConfigValues(['openaiSyncCursors']);
            stats.keyChanged = true;
            break types;
          }
        }
        if (!page.has_more) break;
      }
    } catch (err) {
      stats.errors.push(`${eventType}: ${syncErrorText(err)}`);
      // A rolled-back file may have created people that no longer exist.
      userCache.clear();
    }
  }
  if (Object.values(stats.prompts).some((n) => n > 0)) await noteFirstTelemetry('openai');
  return stats;
}

/**
 * Writes OpenAI Compliance API files straight into the tables, through the same code
 * as the sync, without fetching anything: the sample data's ChatGPT and Codex
 * activity (scripts/demo/11-chatgpt-codex.ts). Does not record a first OpenAI
 * prompt, so the sample loader can still tell sample rows from real ones.
 */
export async function importOpenAiFiles(files: unknown[][], nowS: number = Math.floor(Date.now() / 1000)): Promise<OpenAiSyncStats> {
  const stats = emptyStats();
  const client = await getTypedClient();
  const floors = { cowork: nowS - 90 * 86400, code: nowS - 90 * 86400 };
  const userCache = new Map<string, string>();
  const excluded = await loadExcludedEmails();
  for (const records of files) {
    raiseAlerts(await storeFile(client, records, floors, stats, userCache, excluded));
    stats.files++;
  }
  return stats;
}
