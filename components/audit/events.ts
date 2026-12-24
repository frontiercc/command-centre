// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What the Audit Log loads (events, sessions and their messages) and the plain helpers that turn
// one into words.
import { STRIPPED_MARKER } from '@/lib/retention/marker';
import type { SpendSplit } from '@/lib/finance/where-money-went';

export interface AuditEvent {
  id: string;
  /** The app, when the prompt came from Claude in Office or Claude in Google. */
  product?: string | null;
  user_id: string;
  department?: string | null;
  event_type: string;
  surface: string;
  content_preview: string | null;
  metadata: string | null;
  flagged: number;
  flag_reason: string | null;
  pii_verdict_reason?: string | null;
  /** The text is withheld for this viewer's role (Admin → Roles). */
  text_withheld?: boolean;
  occurred_at: number;
  ingested_at: number;
  session_id?: string;
  prompt_id?: string | null;
  _source?: string;
  session_enrichment?: string | null;
}

export interface SessionEnrichment {
  cost_usd: number | null;
  /** New input; cached input is cached_tokens. */
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
  tool_call_count: number | null;
  unique_tools: string | null;
  models_used: string | null;
  duration_secs: number | null;
  files_uploaded: string | null;
  git_branch: string | null;
  cwd: string | null;
  total_commits: number | null;
  total_errors: number | null;
}

export interface SessionSpend {
  conversation: SpendSplit;
  prompt: SpendSplit | null;
}

const EVENT_TYPE_LABELS: Record<string, string> = {
  code_user_message: 'Prompt',
  cowork_user_message: 'Prompt',
  cowork_assistant_message: 'Assistant response',
  cowork_tool_result: 'Tool result',
  cowork_session_init: 'Session start',
  cowork_message: 'System event',
  cowork_git_diff: 'Git diff',
  cowork_skill_event: 'Skill invoked',
  cowork_mcp_event: 'Connector used',
  chat_prompt: 'User prompt',
};

export const RETENTION_MARKER = STRIPPED_MARKER;

export function cleanUserName(userId: string | null | undefined): string {
  if (!userId) return 'not set';
  if (userId.includes('@')) return userId.split('@')[0].replace(/([a-z])([A-Z])/g, '$1 $2');
  return userId;
}

export function formatEventType(eventType: string): string {
  const label = EVENT_TYPE_LABELS[eventType];
  if (label) return label;
  // Fallback: strip surface prefix and humanise
  const text = eventType
    .replace(/^(cowork|code|chat)_/, '')
    .replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function timeOf(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString('en-GB');
}

export interface CoworkMessage {
  id: string;
  session_id: string;
  user_id: string | null;
  message_type: string;
  role: string | null;
  prompt_id: string | null;
  content_preview: string | null;
  content_full: string | null;
  text_withheld?: boolean;
  tool_name: string | null;
  tool_input_preview: string | null;
  tool_output_preview: string | null;
  token_usage: string | null;
  model: string | null;
  flagged: number;
  flag_reason: string | null;
  synced_resources: string | null;
  occurred_at: number;
  /** The opening of the AI's reply to this prompt (first 50 words), with its length and model. */
  reply_opening?: string | null;
  reply_words?: number | null;
  reply_has_code?: number | null;
  reply_model?: string | null;
}

/** Who answered in a session, from where its prompts came. */
export const answeredBy = (source: string | null | undefined) => (source === 'codex' ? 'Codex' : source === 'chatgpt_chat' || source === 'chatgpt_work' ? 'ChatGPT' : 'Claude');

export interface ChatThreadMessage {
  text_withheld?: boolean;
  id: string;
  role: 'user' | 'assistant';
  content: string;
  occurred_at: number;
  flagged: number;
  flag_reason: string | null;
  model?: string | null;
  artifacts_count?: number;
  generated_files_count?: number;
}
