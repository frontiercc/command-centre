// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Admin pages: what a switch or button says it does is what it does.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArchiveActions } from '@/components/admin/ArchiveActions';
import { IntegrationRow } from '@/components/admin/SystemHealthCard';
import { cleanupLabel, retentionModeHint } from '@/components/admin/retention-wording';
import { MODEL_UNAVAILABLE_MESSAGE } from '@/components/usecases/SkillDraftPanel';

(globalThis as { React?: typeof React }).React = React;
const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const noop = () => {};

describe('Admin, Data', () => {
  const actions = (archiveEnabled: boolean) => renderToStaticMarkup(createElement(ArchiveActions, {
    archiveEnabled, canTest: true, testing: false, saving: false, testResult: null, onTest: noop, onSave: noop,
  }));

  it('can save the archive switched off; the connection test needs it on', () => {
    expect(actions(false)).toContain('Save archive settings');
    expect(actions(false)).not.toContain('Test connection');
    expect(actions(true)).toContain('Save archive settings');
    expect(actions(true)).toContain('Test connection');
    // Outside the part of the page that hides with the switch.
    expect(read('app/admin/data/page.tsx')).toMatch(/\n          \)\}\n\n          <ArchiveActions/);
  });

  it('names the clean-up from the saved switch', () => {
    expect(cleanupLabel(true, false)).toBe('Archive and clean up now');
    expect(cleanupLabel(false, false)).toBe('Run cleanup now');
    expect(cleanupLabel(true, true)).toBe('Archiving and cleaning up...');
    expect(cleanupLabel(false, true)).toBe('Running...');
    expect(read('app/admin/data/page.tsx')).toContain('cleanupLabel(archiveSaved, cleanupRunning)');
  });

  it('says both retention modes delete usage and spend records', () => {
    expect(retentionModeHint(false, false)).toBe('Both modes delete Claude Code usage and spend records past their period.');
    expect(retentionModeHint(true, false)).toBe('Both modes delete Claude Code, ChatGPT and Codex usage and spend records past their period.');
    expect(retentionModeHint(true, true)).toBe('Both modes delete ChatGPT and Codex usage and spend records past their period.');
  });
});

describe('Admin pages', () => {
  it('say nothing about how the product was built or tested', () => {
    const text = ['app/admin/use-cases/page.tsx', 'components/admin/security/ApiKeysForm.tsx', 'components/admin/code-pulse/FrameworkAdminPanel.tsx'].map(read).join('\n');
    expect(text).not.toMatch(/validated on real data|not yet measured|not yet verified/i);
  });
  it('never promise project tracking, which nothing captures: the panel and the column need data', () => {
    const person = read('app/admin/users/[id]/page.tsx');
    expect(person).not.toMatch(/will appear here once cowork/i);
    expect(person).toMatch(/coworkActivity\.projects\.length > 0 && \(\n\s*<Panel title="Claude Cowork activity"/);
    expect(read('app/admin/files/page.tsx')).toMatch(/hasProjects && <th/);
  });
});

describe('System health', () => {
  const row = (status: string) => renderToStaticMarkup(createElement(IntegrationRow as React.FC<{ i: unknown; now: number }>, {
    i: { key: 'k', label: 'GitHub', status, lastSucceededAt: 900, lastFailedAt: 900, lastError: null }, now: 1000,
  }));
  it('dates an integration by its last run', () => {
    expect(row('ok')).toContain('Last run succeeded');
    expect(row('failing')).toContain('Last run failed');
  });
});

describe('Admin, Risk Scoring', () => {
  const page = read('app/admin/risk/page.tsx');
  it('no longer offers the two settings nothing used, and says what the token one covers', () => {
    expect(page).not.toMatch(/File access limit|Inactivity threshold|riskFileAccessLimit|riskInactivityDays/);
    expect(page).toContain('hint="Codex only.');
  });
  it('says the policy and risk switches cover the daily AI check only', () => {
    expect(page).not.toMatch(/credential-like content', value|Data exfiltration patterns, security/);
    expect(page).toContain("It does not read prompts, so it cannot find a breach in what somebody typed. Sensitive-data alerts are separate and always on.'");
    expect(page).toContain("the daily AI check sees in that activity, not in prompts. Intent alerts are separate, and set under Intent Detection.'");
  });
});

describe('the Claude connection', () => {
  it('is not called an Anthropic API key, which a hub on Amazon Bedrock does not use', () => {
    for (const file of ['components/pulse/admin/OverviewTab.tsx', 'components/admin/code-pulse/OverviewTab.tsx', 'components/usecases/SkillDraftPanel.tsx', 'app/api/admin/highlights/preview/route.ts']) {
      expect(read(file), file).not.toMatch(/using the Anthropic API key|check the (Anthropic|Claude) API key/);
    }
    for (const file of ['app/page.tsx', 'components/dashboard/GetStartedPanel.tsx', 'app/api/ask/route.ts']) {
      expect(read(file), file).not.toMatch(/needs a Claude API key(?!, or Amazon Bedrock)|Add your Claude API key|No Claude API key/);
    }
    for (const file of ['app/admin/ask/page.tsx', 'app/ask/page.tsx']) expect(read(file), file).not.toMatch(/AI API key|with your AI key/);
    expect(MODEL_UNAVAILABLE_MESSAGE).toContain('Claude connection under Admin → Access & Keys');
  });
});

describe('late answers', () => {
  it('are ignored on each page with filters once a newer request has started', () => {
    for (const file of ['app/audit/page.tsx', 'app/admin/files/page.tsx', 'app/admin/access-audit/page.tsx', 'app/library/page.tsx']) {
      const src = read(file);
      expect(src, file).toContain('useFigures(');
      expect(src.match(/request\.current\(\)/g)?.length, file).toBeGreaterThanOrEqual(3);
    }
  });
  it('typing an email reads the Access Audit Log once the typing stops', () => {
    const src = read('app/admin/access-audit/page.tsx');
    expect(src).toMatch(/setTimeout\(\(\) => setActorEmail\(emailInput\.trim\(\)\), 300\)/);
    expect(src).toContain('value={emailInput}');
  });
  it('a vote that fails reloads the Board under the filters as they are now', () => {
    expect(read('app/library/page.tsx')).toMatch(/\} else \{\n\s+reload\.current\(\);/);
  });
  it("never put one event's conversation in another's pane", () => {
    const open = read('app/audit/page.tsx').split('const handleEventClick')[1].split('const filtersActive')[0];
    expect(open).toContain("const request = beginEvent('event')");
    // Everything set once an answer is in hand is behind the check; the pane is cleared as an event opens.
    expect(open.match(/request\.current\(\)/g)).toHaveLength(5);
    expect(open).toContain('setCoworkLoading(false);\n    setChatThreadLoading(false);');
  });
  it('do not stop Load more asking for the next page', () => {
    expect(read('app/audit/page.tsx')).toContain('onLoadMore={() => fetchEvents(offset + PAGE_SIZE)}');
  });
});
