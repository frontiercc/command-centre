// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The one rule for a Cowork session's kind of work.
import { PC_MESSAGE } from '@/lib/pulse/classification-message';
import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';

/**
 * Task types that name the MECHANISM a session used rather than the work it
 * did — "work where an external connector (MCP tool) was invoked",
 * "specialised skill invoked as a load-bearing part of complex work". They are
 * real classifier outputs and stay in the taxonomy; they simply must not win a
 * session away from a label that says what the work WAS. See
 * buildSessionTaskTypeMap below for the measured effect.
 *
 * `autonomous_workflow` and `multi_file_operation` are deliberately NOT here —
 * they describe the shape of the work, not the tool that carried it out.
 */
export const MECHANISM_TASK_TYPES: ReadonlySet<string> = new Set([
  'connector_assisted',
  'connector_orchestration',
  'skill_assisted',
  'skill_invocation',
]);

/** One session's kind of work, as sessionKindSql returns it. */
export interface SessionKindRow {
  session_id: string;
  task_type: string;
  /** True when the label is a mechanism label (the session had nothing else). */
  mech: boolean;
}

/**
 * The kind-of-work rule, in SQL: one row per session in `sessionIds` (a subquery or a list of
 * ids), carrying its most frequent work-shaped task_type. A mechanism label wins only when the
 * session has nothing else, and the newest occurrence breaks a tie (then the label's name, so
 * the answer never depends on row order). A session with no classification has no row.
 *
 * The one copy of the rule: buildSessionTaskTypeMap (FinOps Model Efficiency) and the session
 * output rate (Work Pulse) both read it, so the database does the work and sends back one row
 * per session instead of every label.
 */
export function sessionKindSql(sessionIds: SQL): SQL {
  const mech = sql.join([...MECHANISM_TASK_TYPES].map(t => sql`${t}`), sql`, `);
  return sql`
    SELECT DISTINCT ON (c.session_id) c.session_id, c.task_type, c.mech
    FROM (
      SELECT cm.session_id, pc.task_type, COUNT(*) AS n, MAX(cm.occurred_at) AS latest,
             (pc.task_type IN (${mech})) AS mech
      FROM pulse_classifications pc
      ${PC_MESSAGE}
      WHERE cm.session_id IN (${sessionIds})
      GROUP BY cm.session_id, pc.task_type
    ) c
    ORDER BY c.session_id, c.mech ASC, c.n DESC, c.latest DESC, c.task_type ASC`;
}

/**
 * Build a session_id → task_type map from `pulse_classifications`.
 *
 * `pulse_classifications.cowork_message_id` points at the CLASSIFIED
 * `cowork_user_message` row (see `lib/pulse/classifier.ts` — it classifies
 * the user's prompt, never the API-request row that carries spend). Spend
 * lives on a DIFFERENT `cowork_messages` row (`message_type='cowork_api_request'`)
 * in the SAME session — so task_type attribution must join through
 * `cowork_messages` to read each classification's `session_id`, then
 * collapse a session's (possibly several) classifications to ONE task_type:
 * most-frequent wins; a tie breaks on whichever task_type's most recent
 * occurrence is newest. Sessions with no classification at all are absent
 * from the returned map (caller falls back to `UNCLASSIFIED_KEY`).
 *
 * EXPORTED so lib/pulse/cowork/session-output-rate.ts reuses this
 * exact collapse rather than growing a second copy of the most-frequent /
 * newest-tie-break logic.
 *
 * WORK-SHAPED LABELS WIN. Four labels in the Cowork
 * taxonomy describe the MECHANISM a session used rather than the work it did:
 * connector_assisted / connector_orchestration / skill_assisted /
 * skill_invocation are defined as "work where a connector (or skill) was
 * invoked". A long session tags those on every tool call, so most-frequent
 * handed them the session and buried what the work actually was. Measured
 * over 13 weeks: `analysis` appeared on 40 sessions and survived the
 * collapse on 2; `structured_report` 16 -> 1; `synthesis`, `capability_creation`
 * and `multi_file_operation` were wiped out entirely.
 *
 * So the collapse now runs most-frequent over WORK-SHAPED labels first, and
 * only falls back to a mechanism label when a session carries nothing else.
 * `autonomous_workflow` and `multi_file_operation` are NOT mechanism labels —
 * they describe the shape of the work, not the tool that did it.
 *
 * This changes FinOps Model Efficiency's activity axis as well as the session
 * output rate: spend that was really analysis had been filed under connector
 * work. Both surfaces now attribute it to the work.
 */
export async function buildSessionTaskTypeMap(
  client: Awaited<ReturnType<typeof getTypedClient>>,
  sessionIds: string[],
): Promise<Map<string, string>> {
  const sessionTaskType = new Map<string, string>();
  if (!sessionIds.length) return sessionTaskType;

  // Postgres takes at most 65,535 values in one query, and a big hub has more
  // sessions than that in a quarter, so ask in batches. The database applies the
  // rule (sessionKindSql) and sends back one row per session, not every label.
  const exec = client as unknown as { execute: (q: SQL) => Promise<{ rows: unknown[] }> };
  for (let i = 0; i < sessionIds.length; i += SESSION_ID_BATCH) {
    const part = sessionIds.slice(i, i + SESSION_ID_BATCH);
    const rows = (await exec.execute(sessionKindSql(sql.join(part.map(id => sql`${id}`), sql`, `)))).rows as SessionKindRow[];
    for (const r of rows) sessionTaskType.set(r.session_id, r.task_type);
  }

  return sessionTaskType;
}

/** Session IDs per query in buildSessionTaskTypeMap, well under Postgres's 65,535. */
const SESSION_ID_BATCH = 1000;
