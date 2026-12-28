// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The security checks that ask Claude before raising an alert (a possible personal-data match, a
 * suspicious intent). They cannot run while a prompt is being stored, so each is written to
 * alert_checks in the same transaction as its prompt, made straight after the commit, and deleted
 * once made. A Hub that stops part-way leaves its rows, and any Hub makes them.
 *
 * A row is claimed before it is made, and the claim renewed while it is being made, so two Hubs
 * never make the same check however long Claude takes. A claim nobody renews lapses after LEASE_S;
 * the scheduler looks every cycle for rows left behind.
 */
import { eq, sql } from 'drizzle-orm';
import { v4 as uuidv4 } from 'uuid';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { withoutQueryValues } from '@/lib/db/bad-record';
import { createIntentAlerts } from './intent-alerts';
import { createPiiAlertsWithDedup } from './pii-alerts';
import { recordAlertCheckFailure } from './alert-check-failure';
import type { PiiMatch } from '@/lib/pii/detect';
import type { IntentMatch } from '@/lib/intent/types';

type Client = Awaited<ReturnType<typeof getTypedClient>>;
type Row = typeof schema.alertChecks.$inferSelect;

interface CheckBase { messageId: string; userId: string | null; surface: 'cowork' | 'code' | 'chat'; text: string }
export type AlertCheck = CheckBase & (
  /** `via`: where the match was found, for the alert's wording. `product`: the tool it was typed in. */
  | { kind: 'pii'; matches: PiiMatch[]; via?: string; product?: string }
  /** `product`: the product the prompt was typed in. */
  | { kind: 'intent'; matches: IntentMatch[]; product?: string }
);

const AT_ONCE = 3;
const LEASE_S = 15 * 60;
const RENEW_MS = 5 * 60 * 1000;
export const MAX_ATTEMPTS = 5;

/** Saves a check beside its prompt. Call inside the transaction that stores the prompt, after its row. */
export async function saveAlertCheck(tx: Client, check: AlertCheck): Promise<void> {
  if (check.matches.length === 0) return;
  const { messageId, userId, surface, kind, ...payload } = check;
  // Only where the prompt is stored: a copy the database already held under another id has its own check.
  await tx.execute(sql`INSERT INTO alert_checks (id, message_id, user_id, kind, surface, payload, created_at)
    SELECT ${uuidv4()}, m.id, ${userId}::text, ${kind}::text, ${surface}::text, ${JSON.stringify(payload)}::text, ${Math.floor(Date.now() / 1000)}::bigint
    FROM cowork_messages m WHERE m.id = ${messageId}`);
}

/** Takes the oldest check nobody is making. */
async function claimNext(db: Client): Promise<Row | null> {
  const t = schema.alertChecks;
  const now = Math.floor(Date.now() / 1000);
  const rows = await db.update(t)
    .set({ claimed_at: now, attempts: sql`${t.attempts} + 1` })
    .where(sql`${t.id} = (SELECT id FROM alert_checks
      WHERE claimed_at IS NULL OR claimed_at < ${now - LEASE_S}
      ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)`)
    .returning();
  return rows[0] ?? null;
}

async function make(db: Client, row: Row): Promise<void> {
  const t = schema.alertChecks;
  const renew = setInterval(() => {
    db.update(t).set({ claimed_at: Math.floor(Date.now() / 1000) }).where(eq(t.id, row.id)).catch(() => { /* the next renewal, or the lapse, covers it */ });
  }, RENEW_MS);
  try {
    await run(row);
  } finally {
    clearInterval(renew);
  }
}

async function run(row: Row): Promise<void> {
  const p = JSON.parse(row.payload) as { text: string; matches: unknown; via?: string; product?: string };
  if (row.kind === 'pii') {
    await createPiiAlertsWithDedup(row.user_id ?? 'unknown', p.matches as PiiMatch[], p.text, row.message_id, row.surface, p.via, p.product);
  } else {
    await createIntentAlerts(row.user_id, row.surface, row.message_id, p.text, p.matches as IntentMatch[], p.product);
  }
}

/** An error's message without the values of a failed query, which can be the prompt. */
const safeText = (e: unknown) => withoutQueryValues(e instanceof Error ? e.message : String(e));

export interface AlertCheckResult { made: number; failed: number }

/** Makes checks until none is waiting. A failed one is recorded and tried again when its claim lapses, five times in all. */
async function work(result: AlertCheckResult): Promise<void> {
  const db = await getTypedClient();
  for (let row = await claimNext(db); row; row = await claimNext(db)) {
    // Past the limit only when each earlier try ended with its Hub stopping.
    let done = row.attempts > MAX_ATTEMPTS;
    let failure: unknown = done ? new Error(`not made after ${MAX_ATTEMPTS} tries`) : null;
    if (!done) {
      try {
        await make(db, row);
        result.made++;
        done = true;
      } catch (e) {
        failure = e;
        done = row.attempts >= MAX_ATTEMPTS;
      }
    }
    if (failure) {
      result.failed++;
      console.error(`[alert-checks] ${row.kind} check failed:`, safeText(failure));
      await recordAlertCheckFailure(row.kind, row.surface, row.message_id, failure);
    }
    if (done) await db.delete(schema.alertChecks).where(eq(schema.alertChecks.id, row.id));
  }
}

let workers = 0;
let askedAgain = false;

/** Makes every waiting check, up to three at once in this Hub. Returns what this call made. */
export async function makeAlertChecks(): Promise<AlertCheckResult> {
  const result: AlertCheckResult = { made: 0, failed: 0 };
  // All busy: whoever finishes first looks once more, for a check saved as they were finishing.
  if (workers >= AT_ONCE) { askedAgain = true; return result; }
  workers++;
  try {
    do { askedAgain = false; await work(result); } while (askedAgain);
    return result;
  } finally {
    workers--;
  }
}

/** Starts making checks without waiting: for the code that has just stored a prompt. */
export function startAlertChecks(): void {
  makeAlertChecks().catch((e: unknown) => {
    // The rows are saved: the scheduler's next cycle makes them.
    console.error('[alert-checks] stopped early:', safeText(e));
  });
}
