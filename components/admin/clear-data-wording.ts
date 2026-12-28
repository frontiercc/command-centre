// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What "Clear Audit Log & Alerts" deletes, in words, for its question on Admin, Data. Each group
// names the tables behind it, so a table added to lib/admin/clear-data.ts without words here fails
// test/destructive-questions.test.ts.

interface ClearedGroup {
  tables: string[];
  /** The line shown, or null when none of the connected products has such records. */
  text: (connected: { claude: boolean; openai: boolean }) => string | null;
}

const either = (claude: string, openai: string) => (c: { claude: boolean; openai: boolean }) =>
  [c.claude ? claude : '', c.openai ? openai : ''].filter(Boolean).join(', ') || null;

export const CLEARED_GROUPS: ClearedGroup[] = [
  {
    tables: ['cowork_messages'],
    text: c => {
      const products = either('Claude Cowork, Claude Code and Claude Chat', 'ChatGPT and Codex')(c);
      return products && `Every prompt and the activity recorded with it: ${products}`;
    },
  },
  {
    tables: ['code_assistant_meta', 'code_usage_daily', 'cowork_usage_daily'],
    text: c => (c.claude ? 'All Claude Code and Claude Cowork spend and token history. FinOps then shows no Claude spend for any month you have not closed' : null),
  },
  {
    tables: ['openai_costs', 'codex_turns', 'codex_actions', 'openai_replies', 'chatgpt_session_time'],
    text: c => (c.openai ? 'All ChatGPT and Codex spend history, ChatGPT reply times, and Codex turns and actions. FinOps then shows no spend for them for any month you have not closed' : null),
  },
  { tables: ['pulse_events'], text: () => 'New ways of working, including the ones already confirmed' },
  { tables: ['pulse_classifications', 'pulse_skill_runs', 'reply_outcome_sessions'], text: () => 'How each prompt was judged: its tier and kind of work' },
  { tables: ['cowork_skill_invocations', 'cowork_mcp_invocations'], text: () => 'Every recorded use of a skill or connector' },
  { tables: ['agent_actions'], text: () => 'Agent actions' },
  { tables: ['code_spec_steps'], text: () => 'The record of features built from a written spec' },
  { tables: ['alerts'], text: () => 'All alerts, open ones included' },
];

/** The lines for the products this hub has connected. */
export function clearedItems(connected: { claude: boolean; openai: boolean }): string[] {
  return CLEARED_GROUPS.map(g => g.text(connected)).filter((t): t is string => t !== null);
}
