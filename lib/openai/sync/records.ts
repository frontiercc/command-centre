// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The shapes of the OpenAI export records, and how their times are read.

// ── Record shapes (only the fields read) ────────────────────────────────────
export interface Envelope {
  event_id?: string;
  type?: string;
  timestamp?: string;
  actor?: { type?: string; user_id?: string; user_email?: string };
}
export interface ConversationMessageRecord extends Envelope {
  message?: {
    id?: string;
    created_at?: string;
    author?: { type?: string; client_type?: string; model?: string; skills_used_names?: string[] };
    content?: { type?: string; value?: string | null };
    files?: Array<{ id?: string; name?: string }>;
  };
  conversation?: { id?: string; mode?: string };
}
export interface CodexLogRecord extends Envelope {
  event_type?: string;
  client_id?: string;
  event_details?: {
    session_id?: string; prompt_text?: string; model?: string;
    // PROMPT_RESPONSE_RECEIVED: Codex's reply (its first 50 words are kept, lib/compliance/session-turns.ts).
    response_text?: string;
    // APP_MCP_CALL: the MCP tool's name and optional metadata naming its connector.
    name?: string; tool_meta?: { connector?: unknown };
    // TOOL_CALL_*: the tool and its input (read only to spot a commit).
    tool_name?: string; tool_input?: unknown; call_id?: string; tool_call_id?: string;
  };
}

export interface CodexTurnRecord extends Envelope {
  payload?: {
    turn_id?: string; turn_key?: string; session_id?: string; thread_id?: string; product_client_id?: string; model?: string;
    started_at?: string; completed_at?: string; credits?: number; estimated_cost_usd?: number; cost_usd?: number; tags?: string[];
    token_usage?: { uncached_input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
  };
}
interface CostLine {
  cost?: { value?: number; unit?: string };
  estimated_cost_usd?: { value?: number };
}
export interface CostsRecord extends Envelope {
  payload?: {
    day?: string; hour?: number; product?: string; client?: string; model?: string;
    identity?: { email?: string; agent?: { name?: string } };
    measures?: {
      usage?: { text_input_tokens?: number; text_cached_input_tokens?: number; text_output_tokens?: number };
      billing?: CostLine[];
    };
  };
}

export function toSeconds(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
