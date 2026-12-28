// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What the questions before a deletion say is what the deletion does.
import { describe, it, expect } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CLEARED_TABLES } from '@/lib/admin/clear-data';
import { CLEARED_GROUPS, clearedItems } from '@/components/admin/clear-data-wording';
import { cleanupQuestion, retentionChanged } from '@/components/admin/retention-wording';
import { DeletePersonDialogView } from '@/components/admin/DeletePersonDialog';

(globalThis as { React?: typeof React }).React = React;

describe('Clear Audit Log & Alerts', () => {
  it('names something for every table it deletes, and nothing it does not', () => {
    const named = CLEARED_GROUPS.flatMap(g => g.tables);
    expect([...new Set(named)].sort()).toEqual([...CLEARED_TABLES].sort());
  });

  it('names Claude spend, new ways of working and agent actions, for the products connected', () => {
    const claude = clearedItems({ claude: true, openai: false }).join('\n');
    expect(claude).toMatch(/Claude Code and Claude Cowork spend/);
    expect(claude).toMatch(/[Nn]ew ways of working/);
    expect(claude).toMatch(/[Aa]gent actions/);
    expect(claude).not.toMatch(/ChatGPT|Codex/);
    const openai = clearedItems({ claude: false, openai: true }).join('\n');
    expect(openai).toMatch(/ChatGPT and Codex spend/);
    expect(openai).not.toMatch(/Claude/);
    expect(clearedItems({ claude: true, openai: true }).join('\n')).toMatch(/Claude Code and Claude Cowork spend[\s\S]*ChatGPT and Codex spend/);
  });
});

describe('Run cleanup now', () => {
  const saved = {
    retentionCoworkDays: '90', retentionCodeDays: '365', retentionOtelDays: '30', retentionComplianceDays: '365', retentionChatDays: '3',
    retentionErrorDays: '90', retentionAlertsDays: '90', retentionAnalyticsDays: '365', retentionMode: 'strip' as const,
  };
  it('is off while a period on the page differs from the saved one', () => {
    expect(retentionChanged(saved, saved)).toBe(false);
    expect(retentionChanged({ ...saved, retentionCodeDays: '400' }, saved)).toBe(true);
    expect(retentionChanged({ ...saved, retentionMode: 'purge' }, saved)).toBe(true);
  });
  it('names the saved periods it will use, the seven-day minimum included', () => {
    const q = cleanupQuestion(saved, { archive: false, openaiConnected: true, openaiOnly: false });
    expect(q).toContain('Code: 365 days');
    expect(q).toContain('Chat: 7 days');
    expect(q).toContain('OTel events: 30 days');
    expect(q).toMatch(/cannot be undone/);
    // Strip mode: some records only lose their words, others go.
    expect(q).toMatch(/Loses its content, record kept: prompts and replies, OTel events, Compliance events, error events\./);
    expect(q).toMatch(/Deleted: .*spend.*skill and connector uses.*agent actions.*new ways of working.*alerts.*adoption analytics/);
    const purge = cleanupQuestion({ ...saved, retentionMode: 'purge' }, { archive: true, openaiConnected: true, openaiOnly: false });
    expect(purge).toMatch(/copied to your archive/);
    expect(purge).toMatch(/is deleted/);
    expect(purge).not.toMatch(/Loses its content/);
    expect(cleanupQuestion(saved, { archive: false, openaiConnected: false, openaiOnly: false })).not.toMatch(/ChatGPT|Codex/);
    // Settings the page hides on a hub with only OpenAI are not named.
    const openai = cleanupQuestion(saved, { archive: false, openaiConnected: true, openaiOnly: true });
    expect(openai).toContain('Codex: 365 days');
    expect(openai).not.toMatch(/OTel|Cowork|Compliance/);
  });
});

describe('Deleting a person', () => {
  const dialog = (complianceKey: boolean, activityFeed = false, account: boolean | null = true) => renderToStaticMarkup(createElement(DeletePersonDialogView, {
    name: 'Ada Lovelace', complianceKey, activityFeed, account, deleting: false, onCancel: () => {}, onConfirm: () => {},
  }));
  it('says the sign-in account stays, and where to remove it', () => {
    expect(dialog(false)).toContain('Ada Lovelace');
    expect(dialog(false)).toMatch(/sign-in account[\s\S]*stays/);
    expect(dialog(false)).toContain('href="/admin/security"');
    expect(dialog(false, false, false)).not.toMatch(/sign-in account/);
    expect(dialog(false, false, null)).toMatch(/If they have a sign-in account, it stays/);
  });
  it("says a conversation still going can bring its messages back, only with Anthropic's Compliance key", () => {
    expect(dialog(true)).toMatch(/still going/);
    expect(dialog(false)).not.toMatch(/still going/);
  });
  it('says sign-ins and admin actions are still recorded, only while the Activity Feed is on', () => {
    expect(dialog(true, true)).toMatch(/Sign-ins and admin actions are still recorded/);
    expect(dialog(true)).not.toMatch(/Sign-ins and admin actions/);
  });
});
