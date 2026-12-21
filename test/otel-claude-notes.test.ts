// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { isClaudeNote } from '@/lib/otel/claude-notes';
import { isBehindTheScenes } from '@/lib/compliance/session-turns';

const NOTES = [
  '<task-notification>\n<task-id>a0b3</task-id>\n<status>completed</status>\n</task-notification>',
  '\n<task-notification>\n<summary>Monitor event: "build"</summary>\n</task-notification>',
  '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event',
  'Background agent "Check the tests" was stopped by the user.',
  '3 background agents were stopped by the user: "One", "Two", "Three".',
  'Ultrareview stopped.\n\nSession: https://claude.ai/code/session',
  'The user stopped the ultraplan session above. Do not respond to the stop notification — wait for their next message.',
];
const PROMPTS = [
  'Why do I keep seeing <task-notification> in the log?',
  'The background agent was stopped, please start it again',
  'Background agents: how do they work?',
  '3 background agents were enough last time',
  'ultraplan: rewrite the billing module',
  'Here is the approved implementation plan:\n\nImplement this plan.',
  'Continue from where you left off.',
  '<REDACTED>', '/review', '',
];

describe("Claude Code's own notes", () => {
  it.each(NOTES)('is a note: %s', text => { expect(isClaudeNote(text)).toBe(true); expect(isBehindTheScenes(text.trim())).toBe(true); });
  it.each(PROMPTS)('is a prompt: %s', text => { expect(isClaudeNote(text)).toBe(false); });
});
