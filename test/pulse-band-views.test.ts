// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The dashboard's depth sentence, and which product view's figures a panel may show.
import { describe, it, expect } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DepthPanel } from '@/components/pulse/PulseBand';
import { figuresState, latestOnly } from '@/components/shared/figures-state';

(globalThis as { React?: typeof React }).React = React;

/** The words on the panel: what stands between its tags. */
const words = (html: string) => [...html.matchAll(/>([^<]*)</g)].map(m => m[1]).join('');

const sentence = (now: number, before: number) =>
  words(renderToStaticMarkup(createElement(DepthPanel, {
    now: { t1: 1000 - now, t2: 0, t3: now }, before: { t1: 1000 - before, t2: 0, t3: before }, product: 'Claude',
  })));

describe('How deep is the work?', () => {
  it('says held when the two shares read the same, whichever is a fraction higher', () => {
    expect(sentence(151, 149)).toContain('work held at 15% of everything');
    expect(sentence(149, 151)).toContain('work held at 15% of everything');
    expect(sentence(150, 150)).toContain('work held at 15% of everything');
  });
  it('says which way it moved, from and to', () => {
    expect(sentence(200, 150)).toContain('work rose from 15% to 20% of everything');
    expect(sentence(100, 150)).toContain('work fell from 15% to 10% of everything');
  });
});

describe('figures after the product view changes', () => {
  it('are shown only for the view they were read for', () => {
    expect(figuresState('openai', 'openai', null)).toBe('ready');
    expect(figuresState('openai', 'all', null)).toBe('loading');
    expect(figuresState('openai', 'all', 'openai')).toBe('failed');
    expect(figuresState('claude', 'all', 'openai')).toBe('loading');
    expect(figuresState('all', null, null)).toBe('loading');
  });
  it('ignore an answer that a newer request has overtaken', () => {
    const start = latestOnly();
    const first = start();
    expect(first()).toBe(true);
    const second = start();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
    // Another panel's requests are counted apart.
    latestOnly()();
    expect(second()).toBe(true);
  });
});
