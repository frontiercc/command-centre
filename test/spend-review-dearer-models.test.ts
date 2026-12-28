// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A move to a dearer model is never listed or counted as a saving: it says what it costs, leads only
// when a person has nothing else, and stays out of FinOps's Where to save.
import { describe, it, expect } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { couldCostLess, isStepUp, peopleWhoCouldSave } from '@/lib/finance/spend-review-format';
import { indexRoute, pickTopRoute } from '@/lib/finance/spend-review/routes';
import WhereToSave from '@/components/finance/overview/WhereToSave';
import type { ReviewRoute } from '@/lib/finance/spend-review/types';

(globalThis as { React?: typeof React }).React = React;

const stepUp = {
  kind: 'model', direction: 'step_up', fromModel: 'claude-sonnet-5', toModel: 'claude-opus-5', metric: 'deep',
  from: { typicalSessionUsd: 1, rate: 0.2, basis: 'you' }, to: { typicalSessionUsd: 2, rate: 0.5, people: 4, sessions: 30 },
  estSavingUsd: null, priceRatio: 2.5, savingShare: null,
} as unknown as ReviewRoute;
const work = { workLabel: 'Analysis', surface: 'cowork' as const };

describe('a dearer model', () => {
  it('carries its price per token to the index', () => {
    expect(indexRoute(stepUp, { ...work, workShare: 0.9 })).toMatchObject({ direction: 'step_up', priceRatio: 2.5, estSavingUsd: null });
  });

  it('leads only where there is nothing else, however much of the spend it is on', () => {
    const dear = indexRoute(stepUp, { ...work, workShare: 0.9 });
    const tool = { kind: 'tool' as const, toolType: 'skill' as const, name: 's', ...work, workShare: 0.1, estSavingUsd: null };
    expect(pickTopRoute([dear, tool])).toEqual(tool);
    expect(pickTopRoute([dear])).toEqual(dear);
    expect(isStepUp(dear)).toBe(true);
    const people = [{ topRoute: dear }, { topRoute: tool }, { topRoute: null }, {}];
    expect(peopleWhoCouldSave(people)).toBe(1);
    expect(people.filter(couldCostLess)).toEqual([{ topRoute: tool }]); // the filter's rule
  });

  it('is not promised on FinOps', () => {
    const text = (people: number) => renderToStaticMarkup(createElement(WhereToSave, { people, period: '2026-10' }));
    expect(text(1)).toContain('1 person has something to try that could cost less');
    expect(text(0)).toContain('no way for anyone to spend less yet');
  });
});
