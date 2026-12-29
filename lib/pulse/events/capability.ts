// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres: getTypedClient() + schema.<table>. The
// check-then-insert sequence below (capabilityEventExists, then the insert)
// runs inside withTx (lib/db/with-tx.ts) — see frontier.ts's header comment.
// Without a transaction, sequential AWAITED statements leave yield points
// between the check and the write, letting two overlapping
// detectCapabilityCreation runs (e.g. the hourly scheduler racing an
// admin-triggered POST /api/pulse/admin/aggregate) both pass the existence
// check before either writes, producing duplicate capability_creation
// candidates for the same cowork_message_id. withTx makes the check + write
// one Postgres transaction.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withTx } from '@/lib/db/with-tx';
import { cleanPromptText, PROMPT_READ_CHARS } from '@/lib/usecases/prompt-text';
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import { capabilityTitle } from '@/lib/pulse/capability-title';
import { MECHANISM_TASK_TYPES } from '@/lib/finance/model-efficiency';

type TxClient = Awaited<ReturnType<typeof getTypedClient>>;

// ─── Types ────────────────────────────────────────────────────────────────────

interface ClassificationRow {
  id: number;
  user_id: string;
  tier: number;
  task_type: string;
  cowork_message_id: string;
  classified_at: number;
  capability_creation_candidate: number; // stored as 0/1 integer
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Convert a raw task_type slug into a human-readable label.
 * e.g. "engineering:architecture" → "Engineering · Architecture"
 *      "capability_creation"      → "Capability Creation"
 *      "document_drafting"        → "Document Drafting"
 */
export function formatTaskType(slug: string): string {
  return slug
    .replace(/:/g, ' · ')
    .replace(/_/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Check whether a pulse_events row already exists for this cowork_message_id,
 * whatever its status: a dismissed one must not come back as a new candidate.
 *
 * Takes the open transaction handle — callers MUST run this inside the same
 * withTx as the corresponding insert so the check + write is atomic.
 */
async function capabilityEventExists(tx: TxClient, coworkMessageId: string): Promise<boolean> {
  const pe = schema.pulseEvents;
  const rows = await tx
    .select({ id: pe.id })
    .from(pe)
    .where(
      and(
        eq(pe.event_type, 'capability_creation'),
        eq(pe.cowork_message_id, coworkMessageId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Look up a user's team_id from the users table.
 */
async function getUserTeamId(tx: TxClient, userId: string): Promise<string | null> {
  const u = schema.users;
  const rows = await tx.select({ team_id: u.team_id }).from(u).where(eq(u.id, userId)).limit(1);
  return rows[0]?.team_id ?? null;
}

/**
 * What the person typed in a cowork message, without the text the products
 * add around it, to give reviewers context on what triggered a candidate.
 * Null when nothing of theirs is left.
 */
async function getMessagePreview(tx: TxClient, coworkMessageId: string): Promise<string | null> {
  const cm = schema.coworkMessages;
  const rows = await tx
    .select({ text: sql<string | null>`left(COALESCE(${cm.content_full}, ${cm.content_preview}), ${PROMPT_READ_CHARS})` })
    .from(cm)
    .where(eq(cm.id, coworkMessageId))
    .limit(1);
  const text = rows[0]?.text ?? null;
  return text === STRIPPED_MARKER ? null : cleanPromptText(text) || null;
}

// Labels that name how a session worked or that it made a capability, not what the work was.
const NOT_THE_WORK = new Set([...MECHANISM_TASK_TYPES, 'capability_creation']);

/**
 * The kind of work to name a capability after. A label like "capability_creation" says only
 * that a capability was made, so the session's own work label is used instead: the one used at
 * its highest tier, then the most used. Falls back to the given label when the session has none.
 */
async function workLabelFor(tx: TxClient, coworkMessageId: string, taskType: string): Promise<string> {
  if (!NOT_THE_WORK.has(taskType)) return taskType;
  const cm = schema.coworkMessages;
  const pc = schema.pulseClassifications;
  const msg = await tx.select({ session_id: cm.session_id }).from(cm).where(eq(cm.id, coworkMessageId)).limit(1);
  const sessionId = msg[0]?.session_id;
  if (!sessionId) return taskType;
  const rows = await tx
    .select({ task_type: pc.task_type, tier: pc.tier })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(eq(cm.session_id, sessionId), eq(pc.classifier_status, 'classified')));
  const counts = new Map<string, { tier: number; n: number }>();
  for (const r of rows) {
    if (!r.task_type || NOT_THE_WORK.has(r.task_type)) continue;
    const c = counts.get(r.task_type) ?? { tier: 0, n: 0 };
    counts.set(r.task_type, { tier: Math.max(c.tier, r.tier ?? 0), n: c.n + 1 });
  }
  const best = [...counts.entries()].sort((x, y) => y[1].tier - x[1].tier || y[1].n - x[1].n)[0];
  return best ? best[0] : taskType;
}

// ─── Main export ──────────────────────────────────────────────────────────────

/**
 * Detect Capability Creation candidates for a set of recently written
 * classification IDs.
 *
 * For each classification with capability_creation_candidate = 1:
 *   - Write a pulse_events row with event_type = 'capability_creation'
 *     and status = 'candidate'.
 *   - Only if no row exists for this cowork_message_id, dismissed ones included.
 *
 * The candidate row awaits admin confirmation to become 'confirmed'.
 */
export async function detectCapabilityCreation(classificationIds: number[]): Promise<void> {
  if (classificationIds.length === 0) return;

  const db = await getTypedClient();
  const pc = schema.pulseClassifications;

  const rows = (await db
    .select({
      id: pc.id,
      user_id: pc.user_id,
      tier: pc.tier,
      task_type: pc.task_type,
      cowork_message_id: pc.cowork_message_id,
      classified_at: pc.classified_at,
      capability_creation_candidate: pc.capability_creation_candidate,
    })
    .from(pc)
    .where(
      and(
        inArray(pc.id, classificationIds),
        eq(pc.capability_creation_candidate, 1),
        eq(pc.classifier_status, 'classified'),
      ),
    )) as ClassificationRow[];

  if (rows.length === 0) return; // no candidates — avoid opening an empty transaction

  const now = Math.floor(Date.now() / 1000);

  // The whole check-then-insert body runs inside a single transaction so the
  // existence check and the insert it gates can never be split across two
  // overlapping invocations (see the header comment for the race this closes).
  await withTx(db, async (tx) => {
    for (const row of rows) {
      // Skip if we already have a record for this message
      if (await capabilityEventExists(tx, row.cowork_message_id)) continue;

      const teamId = await getUserTeamId(tx, row.user_id);
      const readableType = formatTaskType(await workLabelFor(tx, row.cowork_message_id, row.task_type));

      // Pull the actual prompt snippet so reviewers know what triggered this
      const preview = await getMessagePreview(tx, row.cowork_message_id);
      const snippet = preview?.slice(0, 300) ?? null;

      const body = snippet
        ? `Tier ${row.tier} session flagged as a potential new capability. Prompt: "${snippet}"`
        : `Tier ${row.tier} ${readableType} session flagged as a potential new capability. Awaiting admin review.`;

      await tx.insert(schema.pulseEvents).values({
        user_id: row.user_id,
        event_type: 'capability_creation',
        status: 'candidate',
        title: capabilityTitle(readableType),
        body,
        cowork_message_id: row.cowork_message_id,
        tier: row.tier,
        team_id: teamId,
        detected_at: row.classified_at ?? now,
      });
    }
  });
}
