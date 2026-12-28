// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Use Cases and the Board: a button says what it does, and a panel claims only what it measured.
import { describe, it, expect } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addLabel } from '@/components/usecases/ProcessCanvasCard';
import SpreadPanel from '@/components/usecases/SpreadPanel';
import SkillDraftPanel, { type SkillDraftView } from '@/components/usecases/SkillDraftPanel';
import { DepartmentPicker, draftedDepartments, DraftedDepartments } from '@/components/usecases/ScopeFields';
import LeaderboardSidebar from '@/components/library/LeaderboardSidebar';
import SkillsToTry from '@/components/library/SkillsToTry';
import UnclaimedBanner from '@/components/library/UnclaimedBanner';

(globalThis as { React?: typeof React }).React = React;
const noop = () => {};

describe('Use Cases', () => {
  it('adding a suggestion says how it lands', () => {
    expect(addLabel({ department: 'Sales' })).toBe('Add as confirmed');
    expect(addLabel({ department: null })).toBe('Add as candidate');
  });

  it('an empty Spread panel does not say who has used the skill', () => {
    expect(renderToStaticMarkup(createElement(SpreadPanel, { spread: { departments: [] } }))).toContain('No one to show it to at the moment.');
  });

  it('the first skill download says it also publishes, and nothing waits for a first use', () => {
    const stats = { prompts: 20, distinctPrompts: 20, people: 3, sessions: 5, days: 5, followUps: 5, weeksSpanned: 4, unreadableSessions: 0 };
    const html = (downloadedAt: number | null) => renderToStaticMarkup(createElement(SkillDraftPanel, {
      useCaseId: 'u', onChanged: noop,
      view: { readiness: { ready: true, mode: 'team', missing: [] }, stats, contentOn: true, draft: {
        skillName: 's', description: 'd', bodyMd: '', ownerQuestions: [], citations: {}, corpusStats: stats, thin: false, model: 'm',
        generatedAt: 1, editedAt: null, downloadedAt, libraryEntryId: null,
      } } satisfies SkillDraftView,
    }));
    expect(html(null)).toContain('Download and add to the Board');
    expect(html(5)).toContain('Download zip');
    expect(html(5)).not.toContain('awaiting first use');
  });

  it('a drafted use case takes real departments and points out the others', () => {
    // An unknown department has to be chosen: it never falls back to everyone by itself.
    expect(draftedDepartments(['finance', 'Growth'], undefined, ['Finance', 'Legal'])).toEqual({ chosen: null, known: ['Finance'], unknown: ['Growth'] });
    expect(draftedDepartments(['Growth'], [], ['Finance'])).toMatchObject({ chosen: [], unknown: [] });
    expect(draftedDepartments(['finance'], undefined, ['Finance']).chosen).toEqual(['Finance']);
    // Nothing can be saved before the real list has been read.
    expect(draftedDepartments(['Finance'], undefined, null).chosen).toBeNull();
    const real = (list: string[] | null, failed = false) => ({ list, failed, retry: noop });
    const html = renderToStaticMarkup(createElement(DraftedDepartments, { id: 'x', given: ['Growth'], picked: undefined, onChange: noop, real: real(['Finance']) }));
    expect(html).toContain('No one is in a department called Growth');
    expect(html).toContain('>Everyone</option>');
    const picker = (r: ReturnType<typeof real>) => renderToStaticMarkup(createElement(DepartmentPicker, { id: 'p', value: [], onChange: noop, real: r }));
    expect(picker(real(['Finance']))).toContain('Everyone');
    expect(picker(real([]))).toContain('No one has a department yet');
    expect(picker(real(null, true))).toContain('Try again');
  });
});

describe('The Board', () => {
  const person = (user_id: string, display_name: string) => ({ user_id, display_name, skill_count: 4, connector_count: 2, total_count: 6, top_skills: [], top_connectors: [] });
  it('marks you by who you are, not by equal totals, and says how far back it counts', () => {
    const html = renderToStaticMarkup(createElement(LeaderboardSidebar, {
      users: [person('a', 'Ada'), person('b', 'Ben')], since: 1_790_000_000,
      userRank: { user_id: 'b', rank: 2, skill_count: 4, connector_count: 2, total_count: 6 },
    }));
    expect(html).toContain('Ben (you)');
    expect(html).not.toContain('Ada (you)');
    expect(html).toMatch(/Skill and connector uses since 21 Sept? 2026/);
    expect(html).not.toMatch(/all time/i);
  });
  it('does not claim someone has tried everything, or that unused entries are in use', () => {
    expect(renderToStaticMarkup(createElement(SkillsToTry, { skills: [] }))).toContain('Nothing to suggest yet.');
    expect(renderToStaticMarkup(createElement(UnclaimedBanner, { count: 11, inUse: 9, onDismiss: noop, onClaim: noop }))).not.toContain('These are in use');
  });
});
