// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Compliance API chat sync — user prompts as text
// (PII/intent-flagged at ingest, alert-once on first insert), assistant
// replies as METADATA ONLY (chat_assistant_meta). LIVE-VERIFIED
// against the Enterprise tenant (real org-wide chats syncing clean).
//
// Prompts are stored in cowork_messages with surface 'chat', one session per
// conversation (cowork_sessions), the same way ChatGPT Chat is stored, so
// Work Pulse classifies Claude Chat like every other prompt.
import { and, eq, notLike, sql } from 'drizzle-orm';
import { isBoardHiddenConnector } from '@/lib/library/built-in-connectors';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { detectPii } from '@/lib/pii/detect';
import { replyOutputNames } from '@/lib/otel/output-name';
import { createPiiAlerts } from '@/lib/alerts/pii-alerts';
import { detectIntent } from '@/lib/intent/detect';
import { createIntentAlerts } from '@/lib/alerts/intent-alerts';
import { getCustomCategories } from '@/lib/intent/custom';
import { aliasUserId } from '@/lib/otel/resolve-user';
import { badRecordReason, syncErrorText } from '@/lib/db/bad-record';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { CONTENT_PREVIEW_CHARS } from '@/lib/otel/content-limits';
import { getChatMessages, listChats, ComplianceApiError, type ComplianceChatSummary, type ComplianceChatMessage, type ComplianceTextBlock, type ComplianceToolUseBlock } from './client';
import { noteFirstTelemetry } from '@/lib/setup/first-telemetry';
import { loadExcludedEmails } from '@/lib/ingestion/excluded-emails';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

// System connector names that are infrastructure-level, not named
// integrations — mirrors lib/otel/cowork-receiver.ts's exclusion list.
// Invocation rows are still written for these (usage is still real), but
// they never get an S&C Board library entry.
const SYSTEM_CONNECTOR_NAMES = new Set(['workspace', 'cowork', 'Claude_in_Chrome']);

// Claude.ai's OWN built-in tool families, as they appear in the Compliance
// API export. The July design assumed a built-in tool carried no
// `integration_name`; the first real tenant sync
// showed that Anthropic labels its built-in tool calls with a
// family name too — "File Creation" (bash_tool / create_file / view /
// present_files), "Dynamic Widget" (ask_user_input_v0), and on localhost's
// own synced history "Web Fetch" and "Tool Search" too. Those are not
// connectors: recording them wrote one "Connector Used" row per tool call
// and put "File Creation" on the S&C Board as an unclaimed connector. A real
// connector's integration_name can also contain spaces ("Google Drive" was
// observed alongside), so this is a denylist, not a shape heuristic. Names
// compared case-insensitively. Extend when a new family is observed.
const BUILT_IN_TOOL_FAMILIES = new Set(['file creation', 'dynamic widget', 'web fetch', 'tool search']);

export function isBuiltInToolFamily(integrationName: string | null | undefined): boolean {
  return !!integrationName && BUILT_IN_TOOL_FAMILIES.has(integrationName.trim().toLowerCase());
}

/**
 * Extract named connector invocations from a single chat message's tool_use
 * blocks. Runs for BOTH user and assistant
 * messages — assistant messages are the ones that actually carry tool_use.
 * A bare tool_use with neither `integration_name` nor `mcp_server_url` is a
 * built-in tool (e.g. bash), not a connector call — skipped entirely. So is
 * a tool_use whose `integration_name` is one of Claude.ai's own built-in
 * tool families (BUILT_IN_TOOL_FAMILIES above).
 * `block.input` is NEVER read (may contain arbitrary content).
 * Returns the number of qualifying tool_use blocks processed (not the
 * number of NEW rows — mirrors assistantMeta's count-per-message-processed
 * convention, so a re-sync still reports the blocks it saw even though each
 * call's fixed id (message id and place in it) makes the insert a no-op).
 */
async function extractConnectorInvocations(
  tx: TypedClient,
  msg: ComplianceChatMessage,
  sessionId: string,
  userId: string,
  occurredAt: number,
  nowS: number,
): Promise<number> {
  let count = 0;
  for (const [i, block] of (msg.content || []).entries()) {
    if (block.type !== 'tool_use') continue;
    const tu = block as ComplianceToolUseBlock;
    if (isBuiltInToolFamily(tu.integration_name)) continue; // Claude.ai built-in tool, not a connector

    let mcpServer: string | null = tu.integration_name ?? null;
    if (!mcpServer) {
      if (!tu.mcp_server_url) continue; // bare tool_use — built-in tool, skip
      try {
        mcpServer = new URL(tu.mcp_server_url).host;
      } catch {
        continue; // unparseable URL and no integration_name — skip
      }
      if (!mcpServer) continue;
    }
    const mcpTool = tu.name ?? 'unknown';

    const mcp = schema.coworkMcpInvocations;
    // Before 1.8.0 a message's calls were stored under random ids, one per tool: replaced by one row per call.
    if (count === 0) {
      await tx.delete(mcp).where(and(eq(mcp.session_id, sessionId), eq(mcp.occurred_at, occurredAt), eq(mcp.source, 'compliance'), eq(mcp.surface, 'chat'), notLike(mcp.id, '%:mcp:%')));
    }
    await tx.insert(mcp).values({
      id: `${msg.id}:mcp:${i}`, user_id: userId, session_id: sessionId,
      mcp_server: mcpServer, mcp_tool: mcpTool,
      occurred_at: occurredAt, source: 'compliance', surface: 'chat', success: 1,
    }).onConflictDoNothing();
    count++;

    if (!SYSTEM_CONNECTOR_NAMES.has(mcpServer) && !isBoardHiddenConnector(mcpServer)) {
      await tx.insert(schema.skillLibraryEntries).values({
        name: mcpServer, type: 'connector', surface: 'chat',
        source: 'org', is_published: 0, created_at: nowS, updated_at: nowS,
      }).onConflictDoNothing();
    }
  }
  return count;
}

function displayNameFromEmail(email: string): string {
  const local = email.split('@')[0];
  return local.split(/[._-]/).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

/** Resolve a CCC user id by email; create users + admin_users
 *  (sentinel) rows when unseen. The admin_users sentinel enrolment
 *  (password_hash '__otel_pending__', role 'pulse') mirrors the OTel
 *  receiver, but the email MATCH here is deliberately case-insensitive —
 *  the OTel receiver's match is exact. */
export async function resolveUserByEmail(client: TypedClient, email: string, fallbackId: string, nowS: number): Promise<string> {
  // Two emails an admin merged are one person, as for telemetry and the OpenAI sync.
  const alias = await aliasUserId(client, email.trim().toLowerCase());
  if (alias) {
    await client.update(schema.users).set({ last_seen_at: nowS }).where(eq(schema.users.id, alias));
    return alias;
  }
  const existing = await client
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(sql`lower(${schema.users.email}) = lower(${email})`)
    .limit(1);
  if (existing[0]) {
    await client.update(schema.users).set({ last_seen_at: nowS }).where(eq(schema.users.id, existing[0].id));
    return existing[0].id;
  }
  await client.insert(schema.users).values({
    id: fallbackId, email, display_name: displayNameFromEmail(email),
    source: 'compliance', first_seen_at: nowS, last_seen_at: nowS,
  }).onConflictDoNothing();
  const adminRows = await client
    .select({ id: schema.adminUsers.id }).from(schema.adminUsers)
    .where(eq(schema.adminUsers.email, email.toLowerCase())).limit(1);
  if (!adminRows[0]) {
    await client.insert(schema.adminUsers).values({
      id: fallbackId, email: email.toLowerCase(), password_hash: '__otel_pending__',
      display_name: displayNameFromEmail(email), role: 'pulse',
      linked_cowork_user_id: fallbackId, sso_enabled: 0,
    }).onConflictDoNothing();
  }
  return fallbackId;
}

function textOf(msg: ComplianceChatMessage): string {
  return (msg.content || [])
    .filter((b): b is ComplianceTextBlock => b.type === 'text')
    .map(b => b.text)
    .filter((t): t is string => !!t)
    .join('\n');
}

export async function syncChat(
  client: TypedClient,
  apiKey: string,
  chat: ComplianceChatSummary,
  minOccurredAtS: number,
): Promise<{ prompts: number; assistantMeta: number; connectors: number }> {
  const nowS = Math.floor(Date.now() / 1000);
  const userId = await resolveUserByEmail(client, chat.user.email_address, chat.user.id, nowS);
  const customCategories = await getCustomCategories();

  let prompts = 0;
  let assistantMeta = 0;
  let connectors = 0;
  const pendingPiiAlerts: Array<{ flagReason: string; messageId: string; text: string }> = [];
  const pendingIntentAlerts: Array<{ messageId: string; text: string; matches: import('@/lib/intent/types').IntentMatch[] }> = [];

  let afterId: string | undefined;
  let hasMore = true;
  // Retention floor sent to the API as well as enforced below. Without the
  // bound, a chat that gains one message makes us re-page its ENTIRE history
  // (100 per request, every run) only to drop everything pre-floor. The
  // client-side check stays as belt and braces: it is the guarantee, the
  // bound is the saving.
  const createdAtGte = new Date(minOccurredAtS * 1000).toISOString();
  while (hasMore) {
    const page = await getChatMessages(apiKey, chat.id, { afterId, limit: 100, createdAtGte });

    await withTx(client, async (tx) => {
      for (const msg of page.chat_messages) {
        const occurredAt = Math.floor(new Date(msg.created_at).getTime() / 1000);
        if (!Number.isFinite(occurredAt) || occurredAt < minOccurredAtS) continue; // backfill/retention floor

        // Connector extraction runs for EVERY message (user AND assistant) —
        // assistant messages are the ones that actually carry tool_use blocks.
        // Deliberately OUTSIDE/BEFORE the role branching and the prompt
        // exists-gate below: assistant messages have no prompt row at all,
        // and a re-synced user message would otherwise never re-reach this
        // extraction if it were placed after the exists-gate's `continue`.
        // Idempotent: each call's id is fixed by its message.
        connectors += await extractConnectorInvocations(tx, msg, chat.id, userId, occurredAt, nowS);

        if (msg.role === 'assistant') {
          await tx.insert(schema.chatAssistantMeta).values({
            id: msg.id, conversation_id: chat.id, user_id: userId,
            model: chat.model, // chat-level field — approximate per-message
            artifacts_count: (msg.artifacts || []).length,
            generated_files_count: (msg.generated_files || []).length,
            // What the reply made, by name only: its artifacts' titles and its files' names.
            output_names: replyOutputNames([
              ...(msg.artifacts || []).map(a => a.title),
              ...(msg.generated_files || []).map(f => f.filename),
            ]),
            occurred_at: occurredAt, ingested_at: nowS,
          }).onConflictDoNothing();
          assistantMeta++;
          continue;
        }
        if (msg.role !== 'user') continue;

        const promptText = textOf(msg);
        if (!promptText) continue;

        // Alert-once gate: only flag + alert when the row is NEW.
        const exists = await tx.select({ one: sql<number>`1` }).from(schema.coworkMessages)
          .where(eq(schema.coworkMessages.id, msg.id)).limit(1);
        if (exists.length > 0) continue;

        const piiHits = detectPii(promptText);
        const intentMatches = detectIntent(promptText, customCategories);
        const reasons: string[] = [];
        if (piiHits.length > 0) reasons.push(`PII detected: ${piiHits.join(', ')}`);
        if (intentMatches.length > 0) reasons.push(`Intent detected: ${intentMatches.map(m => m.categoryId).join(', ')}`);
        const flagReason = reasons.length > 0 ? reasons.join(' | ') : null;

        await tx.insert(schema.coworkMessages).values({
          id: msg.id, session_id: chat.id, user_id: userId,
          message_type: 'cowork_user_message', surface: 'chat', source: 'compliance',
          model: chat.model ?? null,
          // The full prompt is kept, as it always was for Claude Chat.
          content_preview: promptText.slice(0, CONTENT_PREVIEW_CHARS), content_full: promptText,
          flagged: flagReason ? 1 : 0, flag_reason: flagReason,
          occurred_at: occurredAt, agent_id: null,
        }).onConflictDoNothing();
        prompts++;

        // One session per conversation; attached file names join its uploads.
        await tx.insert(schema.coworkSessions).values({
          id: chat.id, conversation_id: chat.id, user_id: userId, source: 'compliance',
          started_at: occurredAt, created_at: nowS,
        }).onConflictDoNothing();
        await tx.update(schema.coworkSessions)
          .set({ started_at: sql`LEAST(COALESCE(${schema.coworkSessions.started_at}, ${occurredAt}), ${occurredAt})` })
          .where(eq(schema.coworkSessions.id, chat.id));
        const fileNames = (msg.files || []).map(f => f.filename).filter((n): n is string => !!n);
        if (fileNames.length > 0) {
          const current = (await tx.select({ files: schema.coworkSessions.files_uploaded })
            .from(schema.coworkSessions).where(eq(schema.coworkSessions.id, chat.id)).limit(1))[0];
          let existing: string[] = [];
          try { existing = current?.files ? JSON.parse(current.files) : []; } catch { existing = []; }
          await tx.update(schema.coworkSessions)
            .set({ files_uploaded: JSON.stringify(Array.from(new Set([...existing, ...fileNames]))) })
            .where(eq(schema.coworkSessions.id, chat.id));
        }

        if (piiHits.length > 0) pendingPiiAlerts.push({ flagReason: flagReason!, messageId: msg.id, text: promptText });
        if (intentMatches.length > 0) pendingIntentAlerts.push({ messageId: msg.id, text: promptText, matches: intentMatches });
      }
    });

    // Alerts after commit — flushed PER PAGE (not after the whole while-loop)
    // so a later page's failure can never discard an earlier, already-
    // committed page's alerts: the alert-once gate above keys on row
    // existence, so a lost in-memory alert would never fire again on retry.
    // Alerts only after that page's own commit.
    for (const p of pendingPiiAlerts) {
      await createPiiAlerts(userId, p.flagReason, 'chat', p.messageId, p.text);
    }
    for (const p of pendingIntentAlerts) {
      createIntentAlerts(userId, 'chat', p.messageId, p.text, p.matches).catch(() => { /* must not break sync */ });
    }
    pendingPiiAlerts.length = 0;
    pendingIntentAlerts.length = 0;

    hasMore = page.has_more && !!page.last_id;
    afterId = page.last_id ?? undefined;
  }

  return { prompts, assistantMeta, connectors };
}

/**
 * Run loop over listChats + syncChat: cursor discipline (updated_at.gte on
 * the first run, after_id thereafter), the backfill/retention window, and a
 * per-run cap. A page is only ever processed in full — if fully processing
 * it would exceed the cap, the whole page is skipped this run (re-listed
 * next run; syncChat's onConflictDoNothing makes that re-processing free).
 * Any failure other than a 404 (chat hard-deleted between list and fetch)
 * aborts the run immediately with the cursor left unadvanced, so the failed
 * chat is retried from the same point next run.
 */
export async function runChatSync(): Promise<{ chatsProcessed: number; prompts: number; assistantMeta: number; connectors: number; excluded: number; errors: string[] }> {
  const result = { chatsProcessed: 0, prompts: 0, assistantMeta: 0, connectors: 0, excluded: 0, errors: [] as string[] };
  const apiKey = await getConfigValue('complianceAccessKey');
  if (!apiKey) return result;

  const client = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  const backfillDays = parseInt(await getConfigValue('complianceBackfillDays') || '30', 10) || 30;
  const cap = parseInt(await getConfigValue('complianceChatsPerRun') || '200', 10) || 200;
  // Resurrection guard: retentionChatDays may be SHORTER than the backfill
  // window (e.g. backfill=30 but retention only keeps 7 days of chat
  // content) — without this, a later sync run would re-insert a message
  // that retention had already pruned, resurrecting deleted content. Take
  // the narrower (smaller-days) of the two floors. An unset/0/NaN
  // retentionChatDays leaves the floor at backfill-only (no retention
  // configured yet, or retention disabled for this table).
  const retentionChatDaysRaw = parseInt(await getConfigValue('retentionChatDays') || '', 10);
  const floorDays = (Number.isFinite(retentionChatDaysRaw) && retentionChatDaysRaw > 0)
    ? Math.min(backfillDays, retentionChatDaysRaw)
    : backfillDays;
  const minOccurredAtS = nowS - floorDays * 86400;
  // The Admin → Ingestion exclusion list: a listed person's chats are never
  // fetched or stored, the same as their Claude telemetry and OpenAI records.
  const excluded = await loadExcludedEmails();
  let cursor = (await getConfigValue('complianceChatCursor')) || '';
  // Request pages no bigger than the cap so a cap smaller than the API's
  // default page size (100) still makes forward progress each run — see
  // the cap-check comment below for why an oversized page would otherwise
  // stall the sync forever.
  const limit = Math.min(100, cap);

  try {
    while (result.chatsProcessed < cap) {
      const page = cursor
        ? await listChats(apiKey, { afterId: cursor, limit })
        : await listChats(apiKey, { updatedAtGte: new Date(minOccurredAtS * 1000).toISOString(), limit });
      if (page.data.length === 0) break;

      // Cap check BEFORE processing: only advance the cursor past pages we
      // fully processed. A partially-capped page is re-listed next run.
      if (result.chatsProcessed + page.data.length > cap) break;

      for (const chat of page.data) {
        if (excluded.has((chat.user?.email_address ?? '').trim().toLowerCase())) {
          result.excluded++;
          result.chatsProcessed++;
          continue;
        }
        if (!chat.user?.email_address) { result.chatsProcessed++; continue; } // no person to store it for
        try {
          const r = await syncChat(client, apiKey, chat, minOccurredAtS);
          result.prompts += r.prompts;
          if (r.prompts > 0) await noteFirstTelemetry('chat');
          result.assistantMeta += r.assistantMeta;
          result.connectors += r.connectors;
          result.chatsProcessed++;
        } catch (err) {
          if (err instanceof ComplianceApiError && err.status === 404) {
            result.chatsProcessed++; // hard-deleted between list and fetch — legitimate skip
            continue;
          }
          // A record PostgreSQL refuses would fail the same way every run: leave this chat, say so, go on.
          if (badRecordReason(err)) {
            result.errors.push(`a chat could not be stored: ${syncErrorText(err)}`);
            result.chatsProcessed++;
            continue;
          }
          // Any other failure: abort with cursor unadvanced so the chat is retried.
          result.errors.push(syncErrorText(err));
          return result;
        }
      }

      if (page.last_id) {
        cursor = page.last_id;
        await setConfigValue('complianceChatCursor', cursor);
      }
      if (!page.has_more) break;
    }
  } catch (err) {
    result.errors.push(syncErrorText(err));
  }
  return result;
}
