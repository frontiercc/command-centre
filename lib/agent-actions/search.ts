// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The Audit Log's Agent actions search: which AI agent ran which command, on
 * which machine, and why. By time (required), person, machine or server,
 * command and outcome, grouped by session, newest first. Each step carries the
 * prompt that led to it.
 */
import { departmentMembersSql } from '@/lib/pulse/department-members';
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import type { ActionOutcome } from '@/lib/agent-actions/describe';
import { STRIPPED_MARKER } from '@/lib/retention/marker';

/** Steps read per search; the page says when there were more. */
export const MAX_STEPS = 1000;
/** The longest time one search may cover. */
export const MAX_WINDOW_S = 31 * 86_400;
const PROMPT_CHARS = 500;

export interface ActionFilters {
  fromS: number;
  toS: number;
  person?: string | null;
  machine?: string | null;
  command?: string | null;
  /** Only steps that failed or were not run. */
  problemsOnly?: boolean;
  /** Which AI: claude_code, claude_cowork or codex. */
  tool?: string | null;
  /** A manager's own department; null reads everyone. Applied in the query, so the step limit counts only their people. */
  department?: string | null;
}

export interface ActionStep {
  id: string;
  at: number;
  tool: string;
  connector: string | null;
  command: string | null;
  reason: string | null;
  hidden: string | null;
  outcome: ActionOutcome;
  decidedBy: string | null;
  /** Set when a helper agent made the call, not the main one. */
  helper: string | null;
  prompt: string | null;
}
export interface ActionSession {
  key: string;
  userId: string;
  person: string;
  department: string | null;
  /** Claude Code, Claude Cowork or Codex. */
  tool: string;
  client: string | null;
  machineName: string | null;
  machineId: string | null;
  firstAt: number;
  lastAt: number;
  steps: ActionStep[];
}

export interface ActionRow {
  id: string; user_id: string; surface: string; source: string; session_id: string; occurred_at: number | string; occurred_ms?: number | string | null;
  tool_name: string; connector: string | null; command: string | null; reason: string | null; hidden: string | null;
  outcome: string; decided_by: string | null; agent_id: string | null; agent_name: string | null; client: string | null;
  machine_name: string | null; machine_id: string | null; person: string | null; email: string | null; department: string | null; prompt: string | null;
}

const like = (v: string) => `%${v.replace(/[\\%_]/g, c => `\\${c}`)}%`;

/** Pure: steps grouped into sessions, newest session first, steps in time order. */
export function groupActions(rows: ActionRow[]): ActionSession[] {
  const by = new Map<string, ActionSession>();
  for (const r of rows) {
    const at = Number(r.occurred_at);
    // One person per group: a session id is never shared, but a person never sees another's steps under their name.
    const key = `${r.user_id}|${r.session_id}`;
    let s = by.get(key);
    if (!s) {
      s = {
        key, userId: r.user_id, person: r.person?.trim() || r.email || 'Unknown person', department: r.department,
        tool: r.source === 'codex' ? 'Codex' : r.surface === 'cowork' ? 'Claude Cowork' : 'Claude Code',
        client: r.client, machineName: r.machine_name, machineId: r.machine_id, firstAt: at, lastAt: at, steps: [],
      };
      by.set(key, s);
    }
    s.firstAt = Math.min(s.firstAt, at);
    s.lastAt = Math.max(s.lastAt, at);
    s.machineName ??= r.machine_name;
    s.machineId ??= r.machine_id;
    s.steps.push({
      id: r.id, at, tool: r.tool_name, connector: r.connector, command: r.command, reason: r.reason, hidden: r.hidden,
      outcome: r.outcome as ActionOutcome, decidedBy: r.decided_by,
      helper: r.agent_id ? r.agent_name ?? 'helper agent' : null,
      prompt: r.prompt && r.prompt !== STRIPPED_MARKER ? r.prompt : null,
    });
  }
  const ms = new Map(rows.map(r => [r.id, r.occurred_ms ? Number(r.occurred_ms) : Number(r.occurred_at) * 1000]));
  for (const s of by.values()) s.steps.sort((a, b) => ms.get(a.id)! - ms.get(b.id)! || a.id.localeCompare(b.id));
  return [...by.values()].sort((a, b) => b.lastAt - a.lastAt);
}

/** `hideText`: prompt text is switched off for the caller's role, so commands, reasons and prompts are left out and never searched. */
export async function searchAgentActions(f: ActionFilters & { hideText?: boolean }): Promise<{ sessions: ActionSession[]; truncated: boolean }> {
  const db = await getTypedClient();
  const text = (v: string | null | undefined) => v?.trim() || null;
  const person = text(f.person), machine = text(f.machine), command = text(f.command);
  const rows = await rawAll<ActionRow>(db, sql`
    WITH a AS (
      SELECT a.*, COALESCE(NULLIF(au.display_name, ''), u.display_name) AS person, u.email,
             COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) AS department
        FROM agent_actions a
        LEFT JOIN users u ON u.id = a.user_id
        LEFT JOIN LATERAL (SELECT display_name, department FROM admin_users WHERE linked_cowork_user_id = a.user_id LIMIT 1) au ON true
       WHERE a.occurred_at >= ${f.fromS} AND a.occurred_at < ${f.toS}
         ${person ? sql`AND (u.email ILIKE ${like(person)} OR u.display_name ILIKE ${like(person)} OR au.display_name ILIKE ${like(person)})` : sql``}
         ${machine ? sql`AND (a.machine_name ILIKE ${like(machine)} OR a.machine_id ILIKE ${like(machine)} ${f.hideText ? sql`` : sql`OR a.command ILIKE ${like(machine)}`})` : sql``}
         ${command ? sql`AND (${f.hideText ? sql`` : sql`a.command ILIKE ${like(command)} OR`} a.connector ILIKE ${like(command)} OR a.tool_name ILIKE ${like(command)})` : sql``}
         ${f.problemsOnly ? sql`AND a.outcome IN ('failed', 'refused')` : sql``}
         ${f.tool === 'codex' ? sql`AND a.source = 'codex'` : f.tool === 'claude_code' ? sql`AND a.source = 'otel' AND a.surface = 'code'` : f.tool === 'claude_cowork' ? sql`AND a.surface = 'cowork'` : sql``}
         ${f.department ? sql`AND a.user_id IN (${departmentMembersSql(f.department)})` : sql``}
       ORDER BY a.occurred_at DESC, a.id
       LIMIT ${MAX_STEPS + 1}
    )
    SELECT a.*, p.prompt FROM a
      LEFT JOIN LATERAL (
        SELECT left(COALESCE(m.content_full, m.content_preview), ${PROMPT_CHARS}) AS prompt
          FROM cowork_messages m
         WHERE m.session_id = a.session_id AND m.user_id = a.user_id
           AND m.message_type IN ('code_user_message', 'cowork_user_message')
           AND (m.prompt_id = a.prompt_id OR m.occurred_at <= a.occurred_at)
           -- Claude Code's own note that a helper agent finished is not something the person asked.
           AND COALESCE(m.content_full, m.content_preview) NOT LIKE '<task-notification>%'
         ORDER BY (m.prompt_id IS NOT NULL AND m.prompt_id = a.prompt_id) DESC, m.occurred_at DESC
         LIMIT 1
      ) p ON true
     ORDER BY a.occurred_at DESC, a.id
  `);
  const shown = f.hideText ? rows.map(r => ({ ...r, command: null, reason: null, prompt: null })) : rows;
  return { sessions: groupActions(shown.slice(0, MAX_STEPS)), truncated: rows.length > MAX_STEPS };
}
