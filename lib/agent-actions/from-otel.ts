// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * A Claude Code or Claude Cowork tool call as an agent action, from its OTel
 * tool_decision (allowed, so it started, or refused) and its tool_result (how
 * it ended). Only the decision says who allowed it, so the store joins the two
 * by the tool call's id. The command and Claude's own description of it arrive
 * only with OTEL_LOG_TOOL_DETAILS=1; the machine only with
 * OTEL_RESOURCE_INCLUDE_HOST=1 on the client. Pure.
 *
 * Null for an event that would count a call twice: with no tool call id the two
 * can't be joined, so only the result is kept, or the decision when it refused.
 */
import { parseJson } from '@/lib/api/json';
import type { ActionInput } from '@/lib/agent-actions/store';

type Get = (key: string) => string | undefined;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function otelAction(input: {
  event: 'tool_result' | 'tool_decision'; attr: Get; resource: Get; surface: 'code' | 'cowork';
  userId: string; sessionId: string; promptId: string | null; occurredAt: number; occurredMs?: number | null; eventKey: string; service: string;
}): ActionInput | null {
  const { event, attr, resource } = input;
  const parameters = attr('tool_parameters');
  let params: Record<string, unknown> = {};
  try { const p = parseJson(parameters ?? '{}'); if (p && typeof p === 'object' && !Array.isArray(p)) params = p; } catch { /* not JSON: no parameters */ }
  const tool = attr('tool_name') ?? 'unknown';
  // A connector call: the tool named by an mcp scope, or by its own mcp__server__tool name.
  const named = /^mcp__(.+?)__(.+)$/.exec(tool);
  const scope = attr('mcp_server_scope');
  const server = typeof params.mcp_server_name === 'string' ? params.mcp_server_name : named?.[1] ?? null;
  const isConnector = !!scope || !!named || !!server;
  const connector = isConnector ? (server && !UUID.test(server) ? server : 'a connector') : null;
  const refused = (attr('decision') ?? attr('decision_type')) === 'reject';
  if (event === 'tool_decision' && !refused && !attr('tool_use_id')) return null;
  const ok = (attr('success') ?? 'true') === 'true' || attr('success') === '1';
  return {
    id: `claude:${attr('tool_use_id') ?? input.eventKey}`,
    userId: input.userId, surface: input.surface, source: 'otel', sessionId: input.sessionId, promptId: input.promptId,
    occurredAt: input.occurredAt, occurredMs: input.occurredMs ?? null,
    toolName: isConnector && typeof params.mcp_tool_name === 'string' ? params.mcp_tool_name : named?.[2] ?? tool,
    connector, parameters, toolInput: attr('tool_input'),
    outcome: refused ? 'refused' : event === 'tool_decision' ? 'started' : ok ? 'succeeded' : 'failed',
    decidedBy: attr('decision_source') ?? attr('source') ?? null,
    agentId: attr('agent_id') ?? null, agentName: attr('agent_name') ?? attr('agent.name') ?? null,
    client: input.service,
    machineName: resource('host.name') ?? attr('host.name') ?? null,
    machineId: resource('host.id') ?? attr('host.id') ?? null,
  };
}
