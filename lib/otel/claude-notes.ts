// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Notes Claude Code writes to itself and sends as if a person had typed them.
 *
 * When a helper agent, background command or cloud session finishes, Claude Code
 * queues a note about it as the next turn, and its telemetry reports every queued
 * turn as a `user_prompt` event, with nothing on the event to tell a note from a
 * person's prompt. The text is the only sign. These openings were read from
 * Claude Code 2.1.354; a note with new wording in a later release counts as a
 * prompt until it is added here.
 *
 * Only wording a person would not type belongs here: a real prompt that matches
 * is lost. Turns a person did cause, such as approving a plan, are not notes.
 * With prompt logging off the text is `<REDACTED>`, so a note cannot be told apart.
 */
export const CLAUDE_NOTES: readonly RegExp[] = [
  /^<task-notification>/,
  /^\[SYSTEM NOTIFICATION - NOT USER INPUT\]/,
  /^Background agent "[^\n]*" was stopped by the user\.$/,
  /^\d+ background agents were stopped by the user: "/,
  /^The cloud ultraplan session produced a plan and is waiting for approval\./,
  /^(Ultraplan|Ultrareview) stopped\.\n\nSession: /,
  /^The user stopped the (ultraplan|ultrareview) session above\. Do not respond/,
  /^ultraplan: (cannot launch cloud session|session creation failed|unexpected error)/,
  /^Ultraplan hit an unexpected error during launch\. Wait for/,
];

/** True when a prompt event's text is Claude Code's own note, not something a person asked. */
export function isClaudeNote(text: string): boolean {
  const t = text.trimStart();
  return CLAUDE_NOTES.some(re => re.test(t));
}
