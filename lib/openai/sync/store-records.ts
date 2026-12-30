// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stores one file's records in a single transaction and collects the alerts to raise.
import { saveAlertCheck } from '@/lib/alerts/alert-checks';
import { eq, sql } from 'drizzle-orm';
import { connectorOf } from '@/lib/compliance/session-turns';
import { agentActionsOn, agentActionsSince, storeAgentAction } from '@/lib/agent-actions/store';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { detectPiiWithMatches, type PiiMatch } from '@/lib/pii/detect';
import { detectIntent } from '@/lib/intent/detect';
import { getCustomCategories } from '@/lib/intent/custom';
import type { IntentMatch } from '@/lib/intent/types';
import { CONTENT_PREVIEW_CHARS, CONTENT_FULL_CHARS } from '@/lib/otel/content-limits';
import { resolveOtelUser } from '@/lib/otel/resolve-user';
import { linkLoginQuietly } from '@/lib/db/link-login';
import { openAiAccountOf, noteOpenAiAccount, type NewConflict } from '@/lib/openai/identity';
import { raiseIdentityConflictAlert } from '@/lib/otel/resolve-user';
import { OPENAI_SOURCE_LABELS, OPENAI_USER_SOURCE, type OpenAiSource } from '../sources';
import { type TypedClient, storeActivity, storeSpend, takeOverReply, storeReply } from './store-rows';
import type { OpenAiSyncStats } from './stats';
import { type ReplyRow, interpretRecord, interpretActivity, interpretCodexAction, interpretReply } from './interpret';
import { interpretSpend } from './interpret-spend';
import type { CodexLogRecord } from './records';
import { patchPaths, specSignFromPrompt, specSignsFromTool } from '@/lib/pulse/code/spec-steps';
import { storeSpecSigns } from '@/lib/pulse/code/spec-store';

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0];
  return local.split(/[._-]/).filter(Boolean).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

export interface PendingAlert {
  userId: string;
  source: OpenAiSource;
  surface: 'cowork' | 'code';
  messageId: string;
  sessionId: string;
  text: string;
  pii: PiiMatch[];
  intent: IntentMatch[];
  /** Names of files attached to the message (ChatGPT only). */
  files: string[];
  /** Set for a reply's opening: the alert says it was found in a ChatGPT or Codex reply. */
  via?: string;
}

/**
 * Stores one file's records in a single transaction. Returns the alerts to
 * raise once it has committed, so no alert is ever raised for a row that was
 * rolled back.
 */
export async function storeRecords(
  client: TypedClient,
  records: unknown[],
  floors: { cowork: number; code: number },
  stats: OpenAiSyncStats,
  userCache: Map<string, string>,
  excluded: ReadonlySet<string> = new Set(),
): Promise<PendingAlert[]> {
  const nowS = Math.floor(Date.now() / 1000);
  const customCategories = await getCustomCategories();
  const pending: PendingAlert[] = [];
  const recordActions = await agentActionsOn();
  const actionsSince = await agentActionsSince();
  // Identity conflicts this file created; their alerts are raised after it commits.
  const newConflicts: NewConflict[] = [];

  await withTx(client, async (tx) => {
    // Accounts already checked in this file: an account seen with the person
    // it first resolved to needs no further reads; a clashing one counts each record.
    const accountsOk = new Set<string>();
    newConflicts.length = 0;
    const personFor = async (email: string, surface: 'cowork' | 'code', openaiUserId: string | null = null): Promise<string> => {
      const key = email.trim().toLowerCase();
      let userId = userCache.get(key);
      if (!userId) {
        const resolved = await resolveOtelUser(tx, {
          email,
          installationId: null,
          displayName: displayNameFromEmail(email),
          department: null,
          surface,
          nowS,
          eventCount: 1,
          userSource: OPENAI_USER_SOURCE,
        });
        userId = resolved.userId;
        // An account an admin added by hand is joined to them, as Claude's telemetry does.
        await linkLoginQuietly(tx, email, userId);
        userCache.set(key, userId);
      }
      // One OpenAI account under a second email: an identity conflict (lib/openai/identity.ts).
      if (openaiUserId) {
        const accountKey = `${openaiUserId}\u0000${key}`;
        if (!accountsOk.has(accountKey)) {
          const noted = await noteOpenAiAccount(tx, { openaiUserId, email, userId, surface, nowS });
          if (noted.outcome === 'ok') accountsOk.add(accountKey);
          if (noted.created) newConflicts.push(noted.created);
        }
      }
      return userId;
    };

    // The same exclusion list as Claude's telemetry: nothing is written for
    // these people, no prompt, activity or spend, and no alert is raised.
    const isExcluded = (email: string | null) => !!email && excluded.has(email.trim().toLowerCase());
    // Each person's latest prompt in this file, written once at the end: the
    // OTel receivers keep users.last_seen_at current, and so does this.
    const lastSeen = new Map<string, number>();
    // Stored once every prompt in the file is: a file does not promise its records are in order.
    const replies: ReplyRow[] = [];

    for (const raw of records) {
      stats.records++;
      const it = interpretRecord(raw, floors);
      if (it.kind === 'skip') {
        if (it.reason === 'work_in_codex_log') stats.workInCodexLog++;
        else if (it.reason === 'no_person') stats.noPerson++;
        else if (it.reason === 'too_old') stats.tooOld++;
        else {
          const activity = interpretActivity(raw, floors);
          const action = interpretCodexAction(raw, floors);
          const spend = interpretSpend(raw, floors);
          const reply = interpretReply(raw, floors);
          if (isExcluded(activity?.email ?? action?.email ?? spend?.email ?? reply?.email ?? null)) { stats.excluded++; continue; }
          if (reply) replies.push(reply);
          if (activity) await storeActivity(tx, activity, await personFor(activity.email, activity.surface, openAiAccountOf(raw, activity.email)), stats);
          if (action) {
            const inserted = await tx.insert(schema.codexActions).values({
              id: action.id, user_id: await personFor(action.email, 'code', openAiAccountOf(raw, action.email)), session_id: action.sessionId,
              tool_name: action.toolName, failed: action.failed ? 1 : 0, commit_count: action.commits,
              occurred_at: action.occurredAt,
            }).onConflictDoNothing().returning({ id: schema.codexActions.id });
            if (inserted.length > 0) {
              stats.codexActions++;
              if (!action.failed) {
                const input = (raw as CodexLogRecord).event_details?.tool_input;
                await storeSpecSigns(tx, { userId: await personFor(action.email, 'code', openAiAccountOf(raw, action.email)), sessionId: action.sessionId, product: 'openai', occurredAt: action.occurredAt },
                  specSignsFromTool('apply_patch', patchPaths(input)));
              }
            }
            if (recordActions && action.occurredAt >= actionsSince) {
              const log = raw as CodexLogRecord;
              // A connector's tool is named mcp__<connector>__<tool>, as Claude's are: its arguments are never kept.
              const connector = connectorOf(action.toolName ?? '');
              await storeAgentAction(tx, {
                id: action.id, userId: await personFor(action.email, 'code', openAiAccountOf(raw, action.email)), surface: 'code', source: 'codex',
                sessionId: action.sessionId, occurredAt: action.occurredAt, occurredMs: Date.parse(String(log.timestamp)) || null, toolName: connector?.tool ?? action.toolName ?? 'unknown', connector: connector?.server ?? null,
                toolInput: log.event_details?.tool_input, outcome: action.failed ? 'failed' : 'succeeded', client: log.client_id ?? null,
              });
            }
          }
          if (spend) {
            const surface = spend.kind === 'turn' || (spend.kind === 'cost' && spend.product === 'codex') ? 'code' : 'cowork';
            await storeSpend(tx, spend, spend.email ? await personFor(spend.email, surface, openAiAccountOf(raw, spend.email)) : null, stats);
          }
        }
        continue;
      }
      const row = it.row;
      if (isExcluded(row.email)) { stats.excluded++; continue; }
      const userId = await personFor(row.email, row.surface, openAiAccountOf(raw, row.email));

      const piiMatches = detectPiiWithMatches(row.text);
      const intentMatches = detectIntent(row.text, customCategories);
      const reasons: string[] = [];
      if (piiMatches.length > 0) reasons.push(`PII detected: ${piiMatches.map(m => m.type).join(', ')}`);
      if (intentMatches.length > 0) reasons.push(`Intent detected: ${intentMatches.map(m => m.categoryId).join(', ')}`);
      const flagReason = reasons.length > 0 ? reasons.join(' | ') : null;

      const inserted = await tx.insert(schema.coworkMessages).values({
        id: row.id,
        session_id: row.sessionId,
        user_id: userId,
        message_type: row.messageType,
        surface: row.surface,
        source: row.source,
        model: row.model,
        content_preview: row.text.slice(0, CONTENT_PREVIEW_CHARS),
        content_full: row.text.slice(0, CONTENT_FULL_CHARS),
        flagged: flagReason ? 1 : 0,
        flag_reason: flagReason,
        occurred_at: row.occurredAt,
      }).onConflictDoNothing().returning({ id: schema.coworkMessages.id });

      if (inserted.length === 0) { stats.repeats++; continue; }
      stats.prompts[row.source]++;
      if (row.surface === 'code') await storeSpecSigns(tx, { userId, sessionId: row.sessionId, product: 'openai', occurredAt: row.occurredAt }, [specSignFromPrompt(row.text)]);
      await takeOverReply(tx, row.id, row.sessionId, row.occurredAt);
      lastSeen.set(userId, Math.max(lastSeen.get(userId) ?? 0, row.occurredAt));

      if (row.surface === 'cowork') {
        // One Cowork session per ChatGPT conversation, as the OTel receiver
        // keeps one per Cowork session; attached file names join its uploads.
        await tx.insert(schema.coworkSessions).values({
          id: row.sessionId,
          conversation_id: row.sessionId,
          user_id: userId,
          source: row.source,
          started_at: row.occurredAt,
          created_at: nowS,
        }).onConflictDoNothing();
        await tx.update(schema.coworkSessions)
          .set({ started_at: sql`LEAST(COALESCE(${schema.coworkSessions.started_at}, ${row.occurredAt}), ${row.occurredAt})` })
          .where(eq(schema.coworkSessions.id, row.sessionId));
        if (row.fileNames.length > 0) {
          const current = (await tx.select({ files: schema.coworkSessions.files_uploaded })
            .from(schema.coworkSessions).where(eq(schema.coworkSessions.id, row.sessionId)).limit(1))[0];
          let existing: string[] = [];
          try { existing = current?.files ? JSON.parse(current.files) : []; } catch { existing = []; }
          const merged = Array.from(new Set([...existing, ...row.fileNames]));
          await tx.update(schema.coworkSessions)
            .set({ files_uploaded: JSON.stringify(merged) })
            .where(eq(schema.coworkSessions.id, row.sessionId));
        }
      }

      const files = row.surface === 'cowork' ? row.fileNames : [];
      if (piiMatches.length > 0 || intentMatches.length > 0 || files.length > 0) {
        pending.push({ userId, source: row.source, surface: row.surface, messageId: row.id, sessionId: row.sessionId, text: row.text, pii: piiMatches, intent: intentMatches, files });
      }
    }

    for (const reply of replies.sort((a, b) => a.occurredAt - b.occurredAt)) {
      const stored = await storeReply(tx, reply);
      if (!stored) continue;
      stats.replyOpenings++;
      const matches = detectPiiWithMatches(stored.opening);
      if (matches.length > 0) {
        pending.push({
          userId: stored.userId, source: stored.source, surface: reply.platform === 'codex' ? 'code' : 'cowork',
          messageId: stored.promptId, sessionId: reply.sessionId, text: stored.opening, pii: matches, intent: [], files: [],
          via: reply.platform === 'codex' ? 'a Codex reply' : 'a ChatGPT reply',
        });
      }
    }

    // The security checks, saved with the prompts they are about and made after the commit (lib/alerts/alert-checks.ts).
    for (const a of pending) {
      const check = { userId: a.userId, surface: a.surface, messageId: a.messageId, text: a.text };
      const label = OPENAI_SOURCE_LABELS[a.source];
      await saveAlertCheck(tx, { ...check, kind: 'pii', matches: a.pii, via: a.via ?? `${label} (OpenAI Compliance API)`, product: label });
      await saveAlertCheck(tx, { ...check, kind: 'intent', matches: a.intent, product: label });
    }

    // The prompt's own time, never the sync's (the export runs hours behind),
    // and never moved backwards by an older file.
    for (const [userId, at] of lastSeen) {
      await tx.update(schema.users)
        .set({ last_seen_at: sql`GREATEST(COALESCE(${schema.users.last_seen_at}, 0), ${at})` })
        .where(eq(schema.users.id, userId));
    }
  });

  for (const c of newConflicts) await raiseIdentityConflictAlert(client, c.input, c.conflictId);
  return pending;
}
