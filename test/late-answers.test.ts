// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Pages whose figures follow a choice drop an answer to an earlier one. The guard itself is tested
// in pulse-band-views.test.ts; this keeps every such page on it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

describe('an answer to an earlier choice is dropped', () => {
  it.each(['app/pulse/so-what/page.tsx', 'app/pulse/code/so-what/page.tsx', 'app/pulse/coaching/page.tsx', 'app/pulse/code/coaching/page.tsx'])('%s', page => {
    const src = read(page);
    expect(src).toMatch(/\.then\(d => \{ if \(request\.current\(\)\)/);
    expect(src).toMatch(/\.catch\(e => \{ if \(request\.current\(\)\)/);
    expect(src).toContain('finally(() => { if (request.current())');
    // What is held is shown only for the choice it answers.
    expect(src).toMatch(/const (plan|cards) = state === 'ready'/);
    // After a save it reads what is chosen now, not what was chosen when the save began.
    expect(src).not.toMatch(/load\(data\.department\)/);
    expect(src).toMatch(/load\((\.\.\.)?last\.current\)/);
  });
  it('the list of tasks behind a figure', () => {
    const list = read('components/pulse/MyPulsePanels.tsx').split('export function TaskList')[1].split('export function')[0];
    expect(list).toContain('if (live) { setRows(');
    expect(list).toContain('return () => { live = false; };');
  });
});
