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

/** No one value is longer than this, so the events' part of the payload has a ceiling too. */
const MAX_TEXT = 120;
const MAX_PATHS = 2;
const clip = (v: string | null, max = MAX_TEXT): string | null => (v && v.length > max ? `${v.slice(0, max)}...` : v);
const shortPaths = (paths: unknown): unknown =>
  Array.isArray(paths) ? paths.slice(0, MAX_PATHS).map(p => clip(String(p))) : paths === null ? null : clip(String(paths));

/** Rows with the same fields as one header and bare values: a third of the size. */
const asTable = <T extends object>(rows: T[]) => ({ columns: Object.keys(rows[0] ?? {}), rows: rows.map(r => Object.values(r)) });

/** People listed at most from Anthropic's daily figures, half whose use rose and half whose use fell. */
export const SNAPSHOT_MAX_PEOPLE = 100;

export interface SnapshotSummary {
  latest: string;
  people: number;
  days: Array<{ date: string; people: number; messages: number; conversations: number; commits: number }>;
  changed: Array<{ user_id: string; messages_latest_day: number; messages_usual_day: number; times_usual: number }>;
}

/**
 * Anthropic's daily figures worked out here, so their size is the same for 10 people and 10,000:
 * the organisation's totals by day, and the people furthest from their own usual on the latest day.
 * Usual is the average of the days they were active before it; with none there is nothing to compare.
 */
export function summariseSnapshots(rows: AnalyticsSnapshot[]): SnapshotSummary | null {
  if (rows.length === 0) return null;
  const days = new Map<string, { people: number; messages: number; conversations: number; commits: number }>();
  const people = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const d = days.get(r.snapshot_date) ?? { people: 0, messages: 0, conversations: 0, commits: 0 };
    const messages = r.messages_sent ?? 0;
    if (messages > 0 || (r.conversations ?? 0) > 0) d.people++;
    d.messages += messages; d.conversations += r.conversations ?? 0; d.commits += r.code_commits ?? 0;
    days.set(r.snapshot_date, d);
    const mine = people.get(r.user_id) ?? new Map<string, number>();
    mine.set(r.snapshot_date, messages);
    people.set(r.user_id, mine);
  }
  const latest = [...days.keys()].sort().at(-1)!;
  const compared = [...people].flatMap(([user_id, mine]) => {
    const before = [...mine].filter(([date, m]) => date < latest && m > 0).map(([, m]) => m);
    if (before.length === 0) return [];
    const usual = before.reduce((a, b) => a + b, 0) / before.length;
    const now = mine.get(latest) ?? 0;
    return [{ user_id, messages_latest_day: now, messages_usual_day: Math.round(usual * 10) / 10, times_usual: Math.round((now / usual) * 10) / 10, by: now - usual }];
  }).sort((a, b) => b.by - a.by || a.user_id.localeCompare(b.user_id));
  const half = SNAPSHOT_MAX_PEOPLE / 2;
  const rose = compared.filter(c => c.by > 0).slice(0, half);
  const fell = compared.filter(c => c.by < 0).slice(-half);
  return {
    latest, people: people.size,
    days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({ date, ...d })),
    changed: [...rose, ...fell].map(c => ({
      user_id: c.user_id, messages_latest_day: c.messages_latest_day, messages_usual_day: c.messages_usual_day, times_usual: c.times_usual,
    })),
  };
}

export function formatDataForAnalysis(
  complianceEvents: ComplianceEvent[],
  otelEvents: OtelEvent[],
  snapshots: SnapshotSummary | null,
  coworkMessages: Array<{ user_id: string | null; surface: string; product?: string; message_type: string; flagged: number; flag_reason: string | null; occurred_at: number }> = [],
  chatMessages: Array<{ user_id: string | null; flagged: number; flag_reason: string | null; occurred_at: number }> = [],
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
      }))
    )}`);
  }

  if (otelEvents.length > 0) {
    sections.push(`## OTel Events (last 100)\n${JSON.stringify(
      otelEvents.map(e => ({
        user_id: e.user_id,
        session: e.session_id?.slice(0, 12) ?? null,
        tool_name: clip(e.tool_name, 60),
        file_paths: (() => { try { return shortPaths(e.file_paths ? JSON.parse(e.file_paths) : null); } catch { return clip(e.file_paths); } })(),
        duration_ms: e.duration_ms,
        occurred_at: new Date(e.occurred_at * 1000).toISOString(),
      }))
    )}`);
  }

  if (snapshots) {
    sections.push(`## Anthropic's daily figures (Claude): totals for ${snapshots.people} people, and the people whose use changed most on ${snapshots.latest}\n${JSON.stringify({
      totals_by_day: snapshots.days, people_changed_most: snapshots.changed,
    })}`);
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
            flag_reason: clip(m.flag_reason, 80),
            occurred_at: new Date(m.occurred_at * 1000).toISOString(),
          })))}`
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
            flag_reason: clip(m.flag_reason, 80),
            occurred_at: new Date(m.occurred_at * 1000).toISOString(),
          })))}`
        : '')
    );
  }

  // OpenAI per person: Codex turn tokens and ChatGPT reply counts. Numbers
  // only; no prompt or reply text is read or sent.
  if (openAiActivity.length > 0) {
    sections.push(`## OpenAI Activity per Person (last 24 hours and last 7 days, counts only; each row's values are in the order of the columns)\n${JSON.stringify(
      asTable(openAiActivity.map(a => ({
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
      })))
    )}`);
  }

  return sections.join('\n\n');
}
