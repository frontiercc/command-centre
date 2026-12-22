// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The plain-text summary on the Reports list and at the top of an open report.
import { describe, it, expect } from 'vitest';
import { reportSummary } from '@/lib/reports/summary';

describe('reportSummary', () => {
  it('takes the executive summary, as plain text, up to the next section', () => {
    expect(reportSummary('# Report\n\n## 1. Executive Summary\n\n**Usage is up.**\n\n- `Sales` leads\n- *Finance* follows\n\n### Detail\nMore here.\n\n## 2. Usage\nNot this.'))
      .toBe('Usage is up. Sales leads Finance follows More here.');
  });
  it('reads a bold heading with its text on the same line', () => {
    expect(reportSummary('**Executive summary:** All well.\n**Usage**\nNot this.')).toBe('All well.');
  });
  it('leaves tables and rules out', () => {
    expect(reportSummary('## Executive summary\nBefore.\n| a | b |\n|---|---|\n---\nAfter.')).toBe('Before. After.');
  });
  it('uses the opening when there is no executive summary, without the report period', () => {
    expect(reportSummary('# Report\n**Report period:** 1 to 30 June\nSpend was flat.')).toBe('Spend was flat.');
  });
  it('shortens long text at a whole word', () => {
    const summary = reportSummary(`## Executive summary\n${'word '.repeat(400)}`);
    expect(summary.length).toBeLessThanOrEqual(1501);
    expect(summary.length).toBeGreaterThan(1400);
    expect(summary).toMatch(/ word…$/);
    const opening = reportSummary('word '.repeat(100));
    expect(opening.length).toBeLessThanOrEqual(201);
    expect(opening.length).toBeGreaterThan(150);
  });
  it('gives nothing for an empty report', () => {
    expect(reportSummary('')).toBe('');
  });
});
