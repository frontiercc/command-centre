// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What the Work Pulse overview panels say, where a sentence used to claim more than the figures.
import { describe, it, expect, vi } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const access = vi.hoisted(() => ({ role: 'admin', pages: [] as string[] }));
vi.mock('@/components/shared/useSessionRole', () => ({
  useSessionRole: () => access.role,
  useSessionAccess: () => ({ role: access.role, pages: access.pages, can: (k: string) => access.role === 'admin' || access.pages.includes(k) }),
}));

import { DeptRealWork, Produced, UseCasesNext } from '@/components/pulse/WorkPulseOverview';
import { timesAsLong } from '@/lib/pulse/times-as-long';
import { WorkPulsePanel, type OrgSummary } from '@/components/pulse/PulseBand';

(globalThis as { React?: typeof React }).React = React;
const words = (html: string) => [...html.matchAll(/>([^<]*)</g)].map(m => m[1]).join('');

describe('times as long', () => {
  it('never rounds a small difference to "1 times"', () => {
    expect([1.0, 1.2, 1.4, 2, 3, 6.4].map(r => timesAsLong(r))).toEqual(['about as long', 'about 1.2 times as long', 'about 1.4 times as long', 'about twice as long', 'about three times as long', 'about 6 times as long']);
  });
  it('says less time by hand when it would have been, never a fraction of a time', () => {
    expect(timesAsLong(0.6)).toBe('less time than with AI');
    expect(timesAsLong(0.94, 'Claude')).toBe('less time than with Claude');
    expect(timesAsLong(0.96)).toBe('about as long');
  });
});

describe('Work Pulse overview wording', () => {
  it('says nothing about a floor when there is none', () => {
    const rows = [{ dept: 'Sales', share: 0.4, tasks: 10 }];
    for (const floorPct of [0, null]) {
      const html = words(renderToStaticMarkup(createElement(DeptRealWork, { rows, floorPct })));
      expect(html).toContain('Sales does the most');
      expect(html).not.toContain('floor');
    }
    expect(words(renderToStaticMarkup(createElement(DeptRealWork, { rows, floorPct: 30 })))).toContain('at or above your floor');
  });

  it('says how many sessions the by-hand figure covers', () => {
    const html = words(renderToStaticMarkup(createElement(Produced, {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      output: { hasData: true, rate: 0.25, byTaskType: [] } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      human: { sessions: 42, ratio: 6, claudeMinutes: 60, humanMinutes: { low: 300, likely: 360, high: 400 } } as any,
    })));
    expect(html).toContain('For the 42 sessions with a by-hand estimate, the work would have taken about 6 times as long by hand.');
  });

  it('links only to pages the viewer can open', () => {
    const boxes = [{ department: 'Sales', suggestions: [{ id: '1', title: 'Weekly update' }] }];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const render = () => renderToStaticMarkup(createElement(UseCasesNext, { boxes: boxes as any, items: [{ type: 'coaching', title: 'Coach', detail: 'Sales', reach: 2, href: '/pulse/dept?dept=Sales' }] as any }));
    expect(render()).toContain('/use-cases');
    access.role = 'viewer'; access.pages = ['pulse.overview', 'pulse.dept'];
    try {
      expect(render()).not.toMatch(/href=/);
    } finally { access.role = 'admin'; access.pages = []; }
  });

  it('accounts for everybody not doing the work, and says everyone does only when they do', () => {
    const say = (over: Record<string, number>) => {
    const data = {
      signalCards: { oti: null, dds: null, psr: null, ors: null }, tierCounts: { t1: 5, t2: 1, t3: 0 },
      dashboard: {
        weeks: [], otiWeeks: [], orsWeeks: [], tierWeeks: [], priorTierCounts: { t1: 0, t2: 0, t3: 0 }, capabilityWeeks: [],
        capabilitiesRecent: 0, capabilitiesPending: 0, skillSpread: { total: 0, rows: [] }, connectorSpread: { total: 0, rows: [] },
        activePeople30d: 9, deepPeople30d: 2, adminOnlyPeople: 3, tooLittlePeople: 4, ...over,
      },
    } as unknown as OrgSummary;
    return words(renderToStaticMarkup(createElement(WorkPulsePanel, { data, product: 'Claude', actions: true })));
    };
    const html = say({});
    expect(html).toContain('hand over only administrative work (See who). 4 have too few judged tasks to tell.');
    const everyone = 'Everyone active is doing some';
    expect(say({ adminOnlyPeople: 0, tooLittlePeople: 0, elsewherePeople: 7 })).toContain('7 people do deeper work in another product.');
    expect(say({ adminOnlyPeople: 0, tooLittlePeople: 0, elsewherePeople: 7 })).not.toContain(everyone);
    expect(say({ adminOnlyPeople: 0, tooLittlePeople: 0 })).toContain('The others have since been deactivated.');
    expect(say({ adminOnlyPeople: 0, tooLittlePeople: 0, deepPeople30d: 9 })).toContain(everyone);
    expect(say({ adminOnlyPeople: 1, tooLittlePeople: 4, elsewherePeople: 2 })).toContain('1 person hands over only administrative work (See who). 4 have too few judged tasks to tell. 2 do deeper work in another product.');
    expect(say({ adminOnlyPeople: 0, tooLittlePeople: 1, elsewherePeople: 1 })).toContain('1 person has too few judged tasks to tell. 1 does deeper work in another product.');
    // Nobody active: nothing is said about them.
    const nobody = say({ adminOnlyPeople: 0, tooLittlePeople: 0, activePeople30d: 0, deepPeople30d: 0 });
    expect(nobody).not.toContain(everyone);
    expect(nobody).not.toContain('deactivated');
  });
});
