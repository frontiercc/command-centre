// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The usage data the anomaly detector is shown, as text.
import type { ComplianceEvent, OtelEvent, AnalyticsSnapshot } from '@/lib/db/queries';
import type { OpenAiPersonActivity } from '@/lib/openai/activity-by-person';

/**
 * A person's Codex tokens (new input and output) in the last 24 hours, as a multiple of their usual
 * day: the average of the days they used Codex among the six before. Days off are left out, or anyone
 * who uses it a few days a week would look unusual. Null with none: there is nothing to compare with.
 */
export function codexTokensTimesUsual(a: OpenAiPersonActivity): number | null {
  const last = a.codex_input_tokens_24h + a.codex_output_tokens_24h;
  const before = a.codex_input_tokens_7d + a.codex_output_tokens_7d - last;
  return before > 0 && a.codex_days_before > 0 ? Math.round((last / (before / a.codex_days_before)) * 10) / 10 : null;
}

export function formatDataForAnalysis(
  complianceEvents: ComplianceEvent[],
  otelEvents: OtelEvent[],
  snapshots: AnalyticsSnapshot[],
  coworkMessages: Array<{ user_id: string | null; surface: string; product?: string; message_type: string; flagged: number; flag_reason: string | null; occurred_at: number }> = [],
  chatMessages: Array<{ user_id: string | null; prompt_length: number; flagged: number; flag_reason: string | null; occurred_at: number }> = [],
  openAiActivity: OpenAiPersonActivity[] = [],
): string {
  const sections: string[] = [];

  if (complianceEvents.length > 0) {
    sections.push(`## Compliance Events (last 100)\n${JSON.stringify(
      complianceEvents.map(e => ({
        id: e.id,
        user_id: e.user_id,
        event_type: e.event_type,
        surface: e.surface,
        flagged: e.flagged,
        occurred_at: new Date(e.occurred_at * 1000).toISOString(),
      })),
      null, 2
    )}`);
  }

  if (otelEvents.length > 0) {
    sections.push(`## OTel Events (last 100)\n${JSON.stringify(
      otelEvents.map(e => ({
        id: e.id,
        user_id: e.user_id,
        session_id: e.session_id,
        tool_name: e.tool_name,
        file_paths: (() => { try { return e.file_paths ? JSON.parse(e.file_paths) : null; } catch { return e.file_paths; } })(),
        duration_ms: e.duration_ms,
        occurred_at: new Date(e.occurred_at * 1000).toISOString(),
      })),
      null, 2
    )}`);
  }

  if (snapshots.length > 0) {
    sections.push(`## Analytics Snapshots (last 7 days)\n${JSON.stringify(
      snapshots.map(s => ({
        user_id: s.user_id,
        date: s.snapshot_date,
        conversations: s.conversations,
        messages_sent: s.messages_sent,
        code_commits: s.code_commits,
        code_prs: s.code_prs,
        surface_chat: s.surface_chat,
        surface_code: s.surface_code,
      })),
      null, 2
    )}`);
  }

  // Cowork + Code surface. The capture path is OTLP (older rows may come from
  // the retired agent), so the heading names the surface, not the pipe.
  if (coworkMessages.length > 0) {
    const flagged = coworkMessages.filter(m => m.flagged);
    sections.push(`## Captured Events: Cowork + Code (last ${coworkMessages.length})\n` +
      `Total: ${coworkMessages.length}, Flagged: ${flagged.length}\n` +
      `Product breakdown: ${JSON.stringify(
        coworkMessages.reduce((acc, m) => { acc[m.product ?? m.surface] = (acc[m.product ?? m.surface] || 0) + 1; return acc; }, {} as Record<string, number>)
      )}\n` +
      (flagged.length > 0
        ? `Flagged events:\n${JSON.stringify(flagged.map(m => ({
            user_id: m.user_id,
            product: m.product ?? m.surface,
            message_type: m.message_type,
            flag_reason: m.flag_reason,
            occurred_at: new Date(m.occurred_at * 1000).toISOString(),
          })), null, 2)}`
        : '')
    );
  }

  // Chat surface: the Compliance API on Enterprise.
  if (chatMessages.length > 0) {
    const flagged = chatMessages.filter(m => m.flagged);
    sections.push(`## Captured Events: Chat Prompts (last ${chatMessages.length})\n` +
      `Total: ${chatMessages.length}, PII Flagged: ${flagged.length}\n` +
      (flagged.length > 0
        ? `PII-flagged prompts:\n${JSON.stringify(flagged.map(m => ({
            user_id: m.user_id,
            prompt_length: m.prompt_length,
            flag_reason: m.flag_reason,
            occurred_at: new Date(m.occurred_at * 1000).toISOString(),
          })), null, 2)}`
        : '')
    );
  }

  // OpenAI per person: Codex turn tokens and ChatGPT reply counts. Numbers
  // only; no prompt or reply text is read or sent.
  if (openAiActivity.length > 0) {
    sections.push(`## OpenAI Activity per Person (last 24 hours and last 7 days, counts only)\n${JSON.stringify(
      openAiActivity.map(a => ({
        user_id: a.user_id,
        codex_turns_24h: a.codex_turns_24h,
        codex_turns_7d: a.codex_turns_7d,
        codex_input_tokens_24h: a.codex_input_tokens_24h,
        codex_input_tokens_7d: a.codex_input_tokens_7d,
        codex_cached_input_tokens_24h: a.codex_cached_input_tokens_24h,
        codex_cached_input_tokens_7d: a.codex_cached_input_tokens_7d,
        codex_output_tokens_24h: a.codex_output_tokens_24h,
        codex_output_tokens_7d: a.codex_output_tokens_7d,
        codex_tokens_times_usual: codexTokensTimesUsual(a),
        chatgpt_chat_replies_24h: a.chatgpt_chat_replies_24h,
        chatgpt_chat_replies_7d: a.chatgpt_chat_replies_7d,
        chatgpt_work_replies_24h: a.chatgpt_work_replies_24h,
        chatgpt_work_replies_7d: a.chatgpt_work_replies_7d,
        last_active: new Date(a.last_at * 1000).toISOString(),
      })),
      null, 2
    )}`);
  }

  return sections.join('\n\n');
}
