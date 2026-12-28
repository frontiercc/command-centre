// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Pure helper: format the measured evidence line for an AI-suggested use-case
 * draft (Register page suggestions tray). Kept separate from the page
 * component so the formatting is unit-testable without a DOM.
 */
export interface SuggestionDraftEvidenceLine {
  matchingRule: { skills: string[]; connectors: string[]; taskTypes: string[]; departments: string[] };
  evidence: { distinctUsers: number; sessionCount: number; departments: string[] };
}

/** A task type slug as words: "structured_report" → "Structured report". Skill and connector
 * names are left as they are, since those are their real names on the S&C Board. */
function taskTypeLabel(slug: string): string {
  const words = slug.replace(/[_-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `{distinctUsers} people · {departments joined or "no department"} · {[...skills,...connectors,...taskTypes].join(' + ')}` */
export function formatSuggestionEvidenceLine(draft: SuggestionDraftEvidenceLine): string {
  const userCount = draft.evidence.distinctUsers;
  const userLabel = `${userCount} ${userCount === 1 ? 'person' : 'people'}`;
  const deptLabel = draft.evidence.departments.length > 0 ? draft.evidence.departments.join(', ') : 'no department';
  const signals = [
    ...draft.matchingRule.skills,
    ...draft.matchingRule.connectors,
    ...draft.matchingRule.taskTypes.map(taskTypeLabel),
  ].join(' + ');
  // A cross-department suggestion can carry no tools at all; no trailing "·".
  return signals ? `${userLabel} · ${deptLabel} · ${signals}` : `${userLabel} · ${deptLabel}`;
}

/** Sessions behind a suggestion by product, read from the session ids it was found in. */
export interface SuggestionProducts { cowork: number; code: number; chat: number; chatgpt: number; codex: number }

/**
 * `chatgpt:` ids are ChatGPT and `codex:` ids Codex (the OpenAI sync's
 * prefixes). Every other id is Claude's: Claude Code when it is in
 * `claudeCodeIds` (sessions with a code_session_stats row), Claude Chat when
 * it is in `found.chatIds`, Claude Cowork when it is in `found.coworkIds`
 * (Cowork, and Claude in Office and Google). An id found in neither takes the suggestion's own surface
 * (`found.surface`, Claude Code for a code suggestion), so every cited
 * session is counted once and the split adds up to the session count shown.
 * Without `found.coworkIds`, every id not in `claudeCodeIds` is Claude Cowork.
 */
export function productsOfSessions(
  ids: string[],
  claudeCodeIds: ReadonlySet<string> = new Set(),
  found: { coworkIds?: ReadonlySet<string>; chatIds?: ReadonlySet<string>; surface?: 'cowork' | 'code' | null } = {},
): SuggestionProducts {
  const out: SuggestionProducts = { cowork: 0, code: 0, chat: 0, chatgpt: 0, codex: 0 };
  for (const id of new Set(ids)) {
    if (id.startsWith('chatgpt:')) out.chatgpt += 1;
    else if (id.startsWith('codex:')) out.codex += 1;
    else if (claudeCodeIds.has(id)) out.code += 1;
    else if (found.chatIds?.has(id)) out.chat += 1;
    else if (!found.coworkIds || found.coworkIds.has(id)) out.cowork += 1;
    else if (found.surface === 'code') out.code += 1;
    else out.cowork += 1;
  }
  return out;
}

/** "Claude Cowork 3 sessions · Claude Code 1 session · ChatGPT 2 sessions": each product with sessions, Claude's first. */
export function formatSuggestionProducts(p: SuggestionProducts): string {
  const n = (k: number) => `${k} session${k === 1 ? '' : 's'}`;
  const parts: string[] = [];
  if (p.cowork > 0) parts.push(`Claude Cowork ${n(p.cowork)}`);
  if (p.code > 0) parts.push(`Claude Code ${n(p.code)}`);
  if (p.chat > 0) parts.push(`Claude Chat ${n(p.chat)}`);
  if (p.chatgpt > 0) parts.push(`ChatGPT ${n(p.chatgpt)}`);
  if (p.codex > 0) parts.push(`Codex ${n(p.codex)}`);
  return parts.join(' · ');
}

/** What the page says after Refresh suggestions when it did not fully run; null when it did. */
export function refreshNoteFor(r: { failed?: boolean; throttled?: boolean } | null): string | null {
  if (r?.failed) return "Some of the work couldn't be read, so suggestions may be missing. Try again later.";
  if (r?.throttled) return 'Suggestions were refreshed less than two minutes ago. Try again shortly.';
  return null;
}
