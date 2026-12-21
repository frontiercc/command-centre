// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Writes agent actions (migration 0070) from the OTel receivers and the OpenAI sync, only while the admin switch is on. */
import { sql } from 'drizzle-orm';
import { getConfigValue } from '@/lib/config';
import { schema } from '@/lib/db/schema';
import type { getTypedClient } from '@/lib/db/client';
import { withoutNul } from '@/lib/api/json';
import { describeAction, type ActionOutcome } from '@/lib/agent-actions/describe';

/** Admin → Ingestion, "Record what AI agents do". Off until an admin turns it on. */
export async function agentActionsOn(): Promise<boolean> {
  return (await getConfigValue('agentActionsEnabled')) === 'true';
}

/** When it was last turned on, in epoch seconds (0 when not known). OpenAI's log reaches back before that, and nothing earlier is recorded. */
export async function agentActionsSince(): Promise<number> {
  return Number(await getConfigValue('agentActionsSince')) || 0;
}

export interface ActionInput {
  /** Stable per tool call, so a repeated delivery stores it once. */
  id: string;
  userId: string;
  surface: 'code' | 'cowork';
  source: 'otel' | 'codex';
  sessionId: string;
  promptId?: string | null;
  occurredAt: number;
  occurredMs?: number | null;
  toolName: string;
  connector?: string | null;
  parameters?: unknown;
  toolInput?: unknown;
  outcome: ActionOutcome;
  decidedBy?: string | null;
  agentId?: string | null;
  agentName?: string | null;
  client?: string | null;
  machineName?: string | null;
  machineId?: string | null;
}

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

const short = (v: string | null | undefined, max = 200): string | null => (v ? v.slice(0, max) : null);

/**
 * One row per tool call. A Claude call arrives twice, as the decision to run it and then its
 * result, in either order: the second fills in what the first did not carry and never undoes it.
 */
export async function storeAgentAction(tx: Pick<TypedClient, 'insert'>, a: ActionInput): Promise<void> {
  const d = describeAction({ tool: a.toolName, parameters: a.parameters, toolInput: a.toolInput, connector: !!a.connector });
  await tx.insert(schema.agentActions).values(withoutNul({
    id: a.id, user_id: a.userId, surface: a.surface, source: a.source, session_id: a.sessionId, prompt_id: a.promptId ?? null,
    occurred_at: a.occurredAt, occurred_ms: a.occurredMs ?? null, tool_name: a.toolName.slice(0, 200), connector: short(a.connector),
    command: d.command, reason: d.reason, hidden: d.hidden, outcome: a.outcome, decided_by: short(a.decidedBy, 40),
    agent_id: short(a.agentId), agent_name: short(a.agentName), client: short(a.client),
    machine_name: short(a.machineName), machine_id: short(a.machineId),
  })).onConflictDoUpdate({
    target: schema.agentActions.id,
    set: {
      // A refused call also sends a failed result; whichever comes first, it was refused.
      outcome: sql`CASE WHEN agent_actions.outcome = 'refused' OR excluded.outcome = 'refused' THEN 'refused' WHEN agent_actions.outcome = 'started' THEN excluded.outcome ELSE agent_actions.outcome END`,
      tool_name: sql`CASE WHEN agent_actions.outcome = 'started' THEN excluded.tool_name ELSE agent_actions.tool_name END`,
      occurred_at: sql`LEAST(agent_actions.occurred_at, excluded.occurred_at)`,
      occurred_ms: sql`LEAST(agent_actions.occurred_ms, excluded.occurred_ms)`,
      connector: sql`COALESCE(agent_actions.connector, excluded.connector)`,
      // A connector call keeps no arguments, even where only one of the two events named the connector.
      command: sql`CASE WHEN COALESCE(agent_actions.connector, excluded.connector) IS NULL THEN COALESCE(agent_actions.command, excluded.command) END`,
      reason: sql`CASE WHEN COALESCE(agent_actions.connector, excluded.connector) IS NULL THEN COALESCE(agent_actions.reason, excluded.reason) END`,
      hidden: sql`CASE WHEN COALESCE(agent_actions.connector, excluded.connector) IS NULL THEN (SELECT string_agg(DISTINCT h, ',' ORDER BY h) FROM unnest(string_to_array(concat_ws(',', agent_actions.hidden, excluded.hidden), ',')) AS h) END`,
      ...Object.fromEntries((['prompt_id', 'decided_by', 'agent_id', 'agent_name', 'machine_name', 'machine_id'] as const)
        .map(c => [c, sql.raw(`COALESCE(agent_actions.${c}, excluded.${c})`)])),
    },
    // Only the same person's same session can add to a call.
    setWhere: sql`agent_actions.user_id = excluded.user_id AND agent_actions.session_id = excluded.session_id`,
  });
}
