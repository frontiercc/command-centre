// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// FinOps and Spend Review words that follow from the figures: the change against last month, the
// month being viewed, seats, products that could not be read, and sections that stay open.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { monthChange } from '@/lib/finance/spend-review-format';
import { RouteText } from '@/components/finance/spend-review/RouteText';
import SeatsFold from '@/components/finance/overview/SeatsFold';
import WhereItGoes from '@/components/finance/WhereItGoes';
import FinopsFold, { OpenFolds } from '@/components/finance/FinopsFold';
import AnthropicCostPanel from '@/components/finance/AnthropicCostPanel';
import OfficeSpendPanel from '@/components/finance/OfficeSpendPanel';
import HeadlineFigures from '@/components/finance/overview/HeadlineFigures';
import CostCentrePanel from '@/components/finance/overview/CostCentrePanel';
import Leaderboard from '@/components/finance/Leaderboard';
import InsightCard from '@/components/finance/InsightCard';
import { ConcentrationCard } from '@/components/finance/FinopsCharts';
import { OpportunityCard } from '@/components/finance/ModelEfficiencySection';
import { SpendFigure } from '@/components/finance/spend-review/SpendFigure';
import { ScheduledTasks } from '@/components/finance/spend-review/ScheduledTasks';
import { WhereTheMoneyGoes } from '@/components/finance/spend-review/WhereTheMoneyGoes';
import { buildDataQualityNotes } from '@/components/finance/overview/helpers';
import type { ChargebackReport } from '@/components/finance/overview/types';

// The test build compiles JSX to React.createElement, which Next does not need in scope.
(globalThis as { React?: typeof React }).React = React;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const html = (c: any, props: any, ...children: any[]) => renderToStaticMarkup(createElement(c, props, ...children))
  .replace(/<!-- -->/g, '').replace(/&#x27;/g, "'");

const fold = (props: { id?: string; title: string }) => createElement(FinopsFold as React.FC<{ id?: string; title: string }>, props, 'rows');

describe('the change against last month', () => {
  it('is New only with no spend last month at all', () => {
    expect(monthChange(4, null, 0.05)).toEqual({ kind: 'new' });
    expect(monthChange(0, null, 1)).toEqual({ kind: 'none' });
    // Used last month, with no price on it: nothing to compare with, and not new.
    expect(monthChange(4, 0, 1)).toEqual({ kind: 'none' });
  });
  it('is the money when last month at the same point is too small for a percentage', () => {
    const c = monthChange(4, 15, 0.04);
    expect(c.kind).toBe('money');
    expect(c.kind === 'money' && c.usd).toBeCloseTo(3.4, 5);
    expect(monthChange(0.6, 15, 0.04)).toEqual({ kind: 'flat' });
  });
  it('is a percentage or a multiple otherwise', () => {
    expect(monthChange(150, 100, 1)).toEqual({ kind: 'pct', delta: 0.5 });
    expect(monthChange(400, 100, 1)).toEqual({ kind: 'times', ratio: 4 });
    expect(monthChange(100.1, 100, 1)).toEqual({ kind: 'flat' });
  });
});

const advice = {
  kind: 'model', direction: 'save', fromModel: 'claude-opus-5-5', toModel: 'claude-haiku-5-5', metric: 'deep',
  from: { typicalSessionUsd: 1, rate: 0.4, basis: 'you' }, to: { typicalSessionUsd: 0.1, rate: 0.4, people: 4, sessions: 30 },
  estSavingUsd: 20, priceRatio: 0.025, savingShare: 0.5,
};

describe('a suggested route', () => {
  it('names the month being viewed, and keeps "this person" lower case inside a sentence', () => {
    const t = html(RouteText, { r: advice, name: 'This person', surface: 'code', when: 'in October 2026' });
    expect(t).toContain('$20.00 less in October 2026 at list price');
    expect(t).toContain("(this person's own sessions)");
    expect(html(RouteText, { r: advice, name: 'Ana', surface: 'code', when: 'this month' })).toContain("(Ana's own sessions)");
  });
  it('says what long prompts cost on Haiku 5.5', () => {
    const t = (longPrompts?: string) => html(RouteText, { r: { ...advice, longPrompts }, name: 'Ana', surface: 'code', when: 'this month' });
    expect(t()).not.toContain('100,000');
    expect(t('noted')).toContain('Its prompts over 100,000 tokens cost five times as much.');
    expect(t('priced')).toContain('its rate for prompts over 100,000 tokens, five times its usual rate');
  });
});

describe('seats', () => {
  const seat = (licensed: number, active: number) => ({ licensed, activeUsers30d: active, unused: Math.max(0, licensed - active), monthlyPriceUsd: null, estUnusedUsd: null, monthlyLicenceUsd: null });
  const t = (licensed: number, active: number) => html(SeatsFold, { report: { seats: seat(licensed, active), chatgptSeats: seat(licensed, active) }, isCurrentMonth: true, openai: true, claudeShown: true });
  it('says when more people were active than there are seats', () => {
    expect(t(35, 40)).toContain('40 people used ChatGPT in the last 30 days, more than the 35 seats entered.');
    expect(t(35, 40)).toContain('40 people used Claude in the last 30 days, more than the 35 licensed seats.');
    expect(t(35, 40)).not.toMatch(/40 of 35|All licensed/);
    expect(t(35, 35)).toContain('All licensed Claude seats active');
    expect(t(35, 30)).toContain('30 of 35 seats used ChatGPT');
  });
});

describe('a product that could not be read', () => {
  const none = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const report = {
    missing: ['cowork'], unallocated: { totalUsd: 0, users: [] }, unpricedModels: [], coworkCostCoverage: { withCost: 0, total: 0 },
  } as unknown as ChargebackReport;
  it('is named, and the total called incomplete', () => {
    expect(buildDataQualityNotes(report)[0]).toBe("Cowork could not be read just now, so the spend on this page is incomplete and the month can't be exported or closed. Reload the page to try again.");
    const t = html(WhereItGoes, { missing: ['cowork'], surfaces: {
      chat: { usd: null, tokens: none, basis: 'dormant' }, code: { usd: 5, tokens: none, basis: 'estimate' }, cowork: { usd: null, tokens: none, basis: 'actual' },
      total: { usd: 5, tokens: none },
    } });
    expect(t).toContain('Cowork: could not be read.');
    expect(t).not.toContain('OpenAI');
  });
});

describe('Claude Chat on Where it goes', () => {
  const none = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  const surfaces = {
    chat: { usd: null, tokens: none, basis: 'dormant' }, code: { usd: 5, tokens: none, basis: 'estimate' }, cowork: { usd: 1, tokens: none, basis: 'actual' },
    chatgpt: { usd: 1, tokens: none, basis: 'openai_rates' }, codex: { usd: 1, tokens: none, basis: 'openai_rates' }, total: { usd: 8, tokens: none },
  };
  it('is said to be left out only when told so, and never on an OpenAI-only hub', () => {
    expect(html(WhereItGoes, { surfaces, chatNotIncluded: true })).toContain("Claude Chat isn't included.");
    expect(html(WhereItGoes, { surfaces })).not.toContain('Claude Chat');
    expect(html(WhereItGoes, { surfaces, chatNotIncluded: true, openaiOnly: true })).not.toContain('Claude Chat');
  });
});

describe('spend with no person on it, on FinOps', () => {
  const user = (userId: string, totalUsd: number) => ({ userId, displayName: userId, codeUsd: totalUsd, coworkUsd: 0, totalUsd });
  const report = (users: ReturnType<typeof user>[]) => ({
    grandTotalUsd: 9, monthToDate: false, costCentres: [], cacheSavingsUsd: null,
    unallocated: { totalUsd: users.reduce((a, u) => a + u.totalUsd, 0), users },
  });
  const headline = (users: ReturnType<typeof user>[]) => html(HeadlineFigures, { report: report(users), period: '2026-10', isAdmin: true, openai: false, openaiOnly: false });
  it('is not a person with no department, and has one line of its own', () => {
    const t = headline([user('u-1', 2), user('(unknown)', 3)]);
    expect(t).toContain('1 person with no department');
    expect(t).toContain('$3.00 of the spend has no person on it, so it is in the total and in Unallocated, and in no one&#x27;s figures.'.replace('&#x27;', "'"));
    expect(headline([user('(unknown)', 3)])).toContain('Everyone has a department');
    expect(headline([user('u-1', 2)])).not.toContain('no person on it');
  });
  it('is not counted, or named as someone, in the cost centre table', () => {
    const t = html(CostCentrePanel, { report: report([user('u-1', 2), user('(unknown)', 3)]), centreKeys: ['unallocated'], openCentres: new Set(['unallocated']), setOpenCentres: () => {}, allCentreRows: false, setAllCentreRows: () => {}, openai: false, openaiOnly: false });
    expect(t).toMatch(/Unallocated<\/button><\/td><td[^>]*>1<\/td>/);
    expect(t).toContain('No person on it');
    expect(t).not.toContain('(unknown)');
  });
  it('reads Not priced for someone whose only use had no price', () => {
    const t = (unpricedOnly?: true) => html(CostCentrePanel, { report: report([{ ...user('u-1', 0), unpricedOnly } as never]), centreKeys: ['unallocated'], openCentres: new Set(['unallocated']), setOpenCentres: () => {}, allCentreRows: false, setAllCentreRows: () => {}, openai: true, openaiOnly: false })
      .split('u-1</td>')[1].split('</tr>')[0];
    expect(t(true)).toContain('Not priced');
    expect(t(true)).not.toContain('$0.00');
    expect(t()).toContain('$0.00');
  });
  it('is not a top spender, in a month closed before this too', () => {
    const t = html(Leaderboard, { leaderboard: [user('(unknown)', 3), user('u-1', 2)], period: '2026-10' });
    expect(t).not.toContain('(unknown)');
    expect(t).toContain('u-1');
  });
});

describe('a past month on FinOps', () => {
  const month = 'October 2026';
  it('is named, never called this month', () => {
    const cards = [
      html(InsightCard, { insight: { facts: { biggestMover: null, concentration: { topCentrePct: null, topUsersPct: null }, projection: null, dataQuality: { unallocatedPct: 0, unpricedModelCount: 0, estimated: false } }, narrative: null }, dataQualityNotes: [], month }),
      html(ConcentrationCard, { costCentres: [], grandTotalUsd: 0, openaiOnly: false, month }),
      html(Leaderboard, { leaderboard: [], period: '2026-10', month }),
    ];
    expect(cards[0]).toContain('October 2026 in cost');
    for (const c of cards) { expect(c).toContain(month); expect(c).not.toMatch(/this month/i); }
    expect(html(Leaderboard, { leaderboard: [] })).toContain('No priced spend this month.');
  });
  it('keeps a section open when its title names the month', () => {
    const t = renderToStaticMarkup(createElement(OpenFolds.Provider, { value: { open: new Set(['cost']), toggle: () => {} } },
      fold({ id: 'cost', title: 'October 2026 in cost' })));
    expect(t).toContain('aria-expanded="true"');
  });
});

describe('model efficiency towards Haiku 5.5', () => {
  const card = (longPrompts?: string) => html(OpportunityCard, { activity: { label: 'Testing', flag: { premiumModel: 'claude-opus-5-5', premiumShare: 0.9, targetModel: 'claude-haiku-5-5', estCeilingUsd: 40, longPrompts } } });
  it('says what long prompts cost', () => {
    expect(card()).not.toContain('100,000');
    expect(card('noted')).toContain('Its prompts over 100,000 tokens cost five times as much.');
    expect(card('priced')).toContain('Worked out at its rate for prompts over 100,000 tokens, five times its usual rate');
  });
});

describe('a review where nothing had a price', () => {
  const totals = { totalUsd: 0, codeUsd: 0, coworkUsd: 0, chatgptUsd: 0, codexUsd: 0, sessions: 1 };
  it('says Not priced, never $0.00', () => {
    const t = html(SpendFigure, { data: { totals, notPriced: ['chatgpt'], isCurrentMonth: true }, products: [{ surface: 'chatgpt', usd: 0 }] });
    expect(t).toContain('Not priced');
    expect(t).not.toContain('$0.00');
    // Used Claude Code at a price, and ChatGPT without one.
    const mixed = html(SpendFigure, { data: { totals: { ...totals, totalUsd: 5, codeUsd: 5 }, notPriced: ['chatgpt'], isCurrentMonth: true }, products: [{ surface: 'code', usd: 5 }, { surface: 'chatgpt', usd: 0 }] });
    expect(mixed).toContain('$5.00');
    expect(mixed).toContain('ChatGPT not priced');
    // Nothing used at all is still $0.00.
    expect(html(SpendFigure, { data: { totals, notPriced: [], isCurrentMonth: true }, products: [] })).toContain('$0.00');
  });
  it('says so for each kind of work and scheduled task too', () => {
    const work = { key: 'k', surface: 'chatgpt', workKey: 'analysis', label: 'Analysis', definition: null, spendUsd: 0, share: 0, sessions: 1, typicalSessionUsd: null, peer: null, routes: [], models: [] };
    const table = html(WhereTheMoneyGoes, { data: { work: [work], isCurrentMonth: true, period: '2026-10', peerWindowDays: 90, modelEfficiency: { modelOrder: [] } }, name: 'Ana', showAll: false, onShowAll: () => {} });
    expect(table).toContain('Not priced');
    expect(table).not.toContain('$0.00');
    const tasks = html(ScheduledTasks, { tasks: [{ name: 'daily', surface: 'code', runs: 2, days: 2, spendUsd: 0, mainModel: null, costlyShare: 0, costlyModel: null, cheaperFamilies: [] }], isCurrentMonth: true });
    expect(tasks).toContain('Not priced');
    expect(tasks).not.toContain('$0.00');
  });
});

describe('a folded section', () => {
  it('stays open while the page reloads: the page remembers which are open', () => {
    const t = (open: string[]) => renderToStaticMarkup(createElement(OpenFolds.Provider, { value: { open: new Set(open), toggle: () => {} } },
      fold({ title: 'Top spenders' })));
    expect(t(['Top spenders'])).toContain('aria-expanded="true"');
    expect(t([])).toContain('aria-expanded="false"');
  });
});

describe('panels for a past month', () => {
  it('name the month', () => {
    const data = { source: 'live', byProduct: [{ product: 'chat', usd: 3 }], byPerson: [] };
    // People excluded from monitoring: said once, and only when someone was left out.
    expect(html(AnthropicCostPanel, { data: { ...data, peopleLeftOut: true } })).toContain('People excluded from monitoring are not listed; the totals include them.');
    expect(html(AnthropicCostPanel, { data })).not.toContain('excluded from monitoring');
    expect(html(AnthropicCostPanel, { data, month: 'October 2026' })).toContain('October 2026, not included in the totals above');
    expect(html(AnthropicCostPanel, { data, month: 'October 2026', alone: true })).not.toContain('totals above');
    expect(html(OfficeSpendPanel, { data: null, scope: 'person', month: 'October 2026' })).toContain('No use of Claude in Office or Google in October 2026.');
  });
});

describe('the pages', () => {
  const page = (p: string) => readFileSync(`app/finops/${p}page.tsx`, 'utf8');
  it('ignore a late answer for a month no longer picked', () => {
    for (const p of ['', 'spend-review/', 'spend-review/[userId]/']) expect(page(p)).toMatch(/if \(!cancelled\)[\s\S]*return \(\) => \{ cancelled = true; \}/);
    for (const p of ['spend-review/', 'spend-review/[userId]/']) expect(page(p)).toContain('answer?.period === period');
  });
  it('pass the past month to every FinOps panel that names one', () => {
    for (const c of ['ModelEfficiencySection', 'InsightCard', 'ConcentrationCard', 'Leaderboard']) expect(page('')).toMatch(new RegExp(`<${c} [^\\n]*month=\\{pastMonth\\}`));
  });
  it('say when last month could not be read, never New', () => {
    expect(page('spend-review/')).toContain('s?.priorCouldNotBeRead');
    expect(page('spend-review/')).toContain('Last month could not be read, so no change is shown');
    const notes = buildDataQualityNotes({ failed: ['lastMonth'], unallocated: { totalUsd: 0, users: [] }, unpricedModels: [], coworkCostCoverage: { withCost: 0, total: 0 } } as unknown as ChargebackReport);
    expect(notes).toEqual(['Last month could not be read just now, so nothing here is compared with it.']);
  });
  it('never show a count of new ways of working that could not be read', () => {
    const cio = readFileSync('app/pulse/cio/page.tsx', 'utf8');
    expect(cio).not.toContain('capabilitiesRecent ?? 0');
    expect(cio).toMatch(/waysState !== 'ready' \|\| confirmedRecent === undefined\s*\? waiting\('New ways of working'/);
  });
  it('say the list waiting for review could not load, never that nothing is waiting', () => {
    const panel = readFileSync('components/pulse/WorkPulseOverview.tsx', 'utf8').split('export function NewWaysOfWorking')[1];
    expect(panel).not.toContain('setList([])');
    expect(panel).toMatch(/list === 'failed'\) return <Frame title="New ways of working"[^>]*><Muted>\{LOAD_FAILED\}/);
  });
  it('keep hidden table headings inside their own scrolling box, so a phone page never scrolls sideways', () => {
    expect(page('spend-review/')).not.toMatch(/className="overflow-x-auto"/);
  });
});
