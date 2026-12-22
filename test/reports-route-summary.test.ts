// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A report's summary is the plain text under its executive summary heading, up
// to the next heading; without that heading, the opening. Reads work it out
// again, so a report stored with formatting marks in its summary reads cleanly.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/auth/admin-auth', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/admin-auth')>();
  return { ...actual, getAdminSession: vi.fn(() => ({ authenticated: true, role: 'admin', userId: 'u1', email: 'u@x.com' })) };
});
vi.mock('@/lib/audit/log', () => ({ logAccess: vi.fn() }));
const insertReport = vi.fn<(r: { content_summary: string }) => Promise<void>>(async () => {});
let stored: { id: string; content_md: string; content_summary: string }[] = [];
vi.mock('@/lib/db/queries', () => ({
  getReports: vi.fn(async () => stored),
  getReportById: vi.fn(async (id: string) => stored.find((r) => r.id === id)),
  insertReport: (r: { content_summary: string }) => insertReport(r),
}));
vi.mock('@/lib/config', () => ({
  getAllConfig: vi.fn(async () => ({ chargebackEnabled: false, useCasesEnabled: false, gdprApplicable: false, lgpdApplicable: false, humanTimeEnabled: 'false', humanTimeCodeEnabled: '' })),
}));
let reply = '';
vi.mock('@/lib/anthropic/ai', () => ({ generateGovernanceReport: async () => reply }));

let route: typeof import('../app/api/ai/report/route');

beforeAll(async () => {
  route = await import('../app/api/ai/report/route');
});
beforeEach(() => insertReport.mockClear());

async function summaryOf(md: string): Promise<string> {
  reply = md;
  insertReport.mockClear();
  const res = await route.POST(new NextRequest('http://localhost/api/ai/report', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}),
  }));
  expect(res.status).toBe(200);
  return insertReport.mock.calls[0][0].content_summary;
}

describe('POST /api/ai/report summary', () => {
  it('takes the text under the Executive Summary heading, up to the next heading', async () => {
    expect(await summaryOf('# Report\n\n## Executive Summary\n\nPosture is good.\nTwo findings.\n\n## Usage\nMore.')).toBe('Posture is good. Two findings.');
  });

  it('takes the rest of the report when no heading follows', async () => {
    expect(await summaryOf('## Executive Summary\nOnly this.')).toBe('Only this.');
  });

  it('finds the heading the report prompt asks for, which is numbered', async () => {
    expect(await summaryOf('# AI Report\n\n**Report period:** 1 May 2026 to 8 May 2026\n\n## 1. Executive summary\n\nPosture is **requires attention**: `3` alerts open.\n\n## 2. Usage\nMore.'))
      .toBe('Posture is requires attention: 3 alerts open.');
    expect(await summaryOf('**1. Executive summary**\nPosture is good.\n**2. Usage**\nMore.')).toBe('Posture is good.');
  });

  it('keeps a bold line or a sub-heading section inside the summary, and stops at the next section', async () => {
    expect(await summaryOf('## 1. Executive summary\n**Overall posture: requires attention**\nThree alerts are open.\n### Findings\nOne key was shared.\n\n## 2. Data sources\nMore.'))
      .toBe('Overall posture: requires attention. Three alerts are open. One key was shared.');
  });

  it('reads text on the heading line itself, and headings without a #', async () => {
    expect(await summaryOf('## Executive summary: Posture is good.\n## 2. Usage\nMore.')).toBe('Posture is good.');
    expect(await summaryOf('**Executive summary:** Posture is good.\n**Usage:** more.')).toBe('Posture is good.');
    expect(await summaryOf('1. Executive summary\nPosture is good.\n2. Usage\nMore.')).toBe('Posture is good.');
  });

  it('takes the formatting out of lists and emphasis and keeps names with underscores', async () => {
    expect(await summaryOf('## Executive Summary\n- **First** point.\n- *Second* point on get_token.\n\n---\n\n| a | b |\n')).toBe('First point. Second point on get_token.');
  });

  it('is never cut in the middle of a word', async () => {
    const s = await summaryOf(`## Executive Summary\n${'compliance '.repeat(400)}`);
    expect(s.endsWith('compliance…')).toBe(true);
    expect(s.length).toBeLessThanOrEqual(1501);
  });

  it('falls back to the opening text when there is no Executive Summary heading', async () => {
    expect(await summaryOf('# Report\n**Report period:** May\n## Usage\nNo summary **here** for my__name.')).toBe('No summary here for my__name.');
    expect((await summaryOf(`# Report\n${'word '.repeat(300)}`)).length).toBeLessThanOrEqual(201);
  });

  it('cleans a report stored with formatting marks, in the list and when opened', async () => {
    stored = [{ id: 'r1', content_md: '# Report\n\n## 1. Executive summary\n\nPosture is **good**.\n\n## 2. Usage\nMore.', content_summary: '# Report\n\n## 1. Exec' }];
    const list = await (await route.GET(new NextRequest('http://localhost/api/ai/report'))).json();
    expect(list[0].content_summary).toBe('Posture is good.');
    const one = await (await route.GET(new NextRequest('http://localhost/api/ai/report?id=r1'))).json();
    expect(one.content_summary).toBe('Posture is good.');
  });
});
