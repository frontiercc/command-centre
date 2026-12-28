// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Work counts in the period its prompts were typed in, not the one Claude judged
// them in: grading can run days behind. Ana typed three prompts in the period,
// judged after it. Ben typed four before it, judged inside it.
import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const sent = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/anthropic/credential', () => ({ getClaudeCredential: async () => 'k' }));
vi.mock('@/lib/anthropic/grounded-json', async (orig) => ({
  ...(await orig<typeof import('@/lib/anthropic/grounded-json')>()),
  createGroundedJson: async ({ userMessage }: { userMessage: string }) => { sent.push(userMessage); return { value: { paragraphs: ['a', 'b', 'c'] } }; },
}));
vi.mock('@/lib/auth/admin-auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/admin-auth')>()),
  getAdminSession: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@x.test' }),
  requireAdmin: async () => ({ authenticated: true, role: 'admin', userId: 'a1', email: 'a@x.test' }),
}));

let sql: TestSql, cleanup: () => Promise<void>;
const DAY = 86400;
const NOW = Math.floor(Date.now() / 1000);
/** The seven days that ended three days ago. */
const START = NOW - 10 * DAY, END = NOW - 3 * DAY;

async function judged(user: string, kind: string, typedAt: number, judgedAt: number, tier = 3) {
  const id = `${user}-${kind}`;
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', 'cowork', 'otel', ?)`, [id, `s-${id}`, user, typedAt]);
  await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at) VALUES (?, ?, ?, ?, 0.9, 'test', ?)`, [id, user, tier, kind, judgedAt]);
}

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  for (const p of ['ana', 'ben']) await sql.run(`INSERT INTO users (id, email, display_name, department) VALUES (?, ?, ?, 'Finance')`, [p, `${p}@x.test`, p]);
  for (const k of ['a1', 'a2', 'a3']) await judged('ana', k, NOW - 5 * DAY, NOW - DAY);
  for (const k of ['b1', 'b2', 'b3']) await judged('ben', k, NOW - 40 * DAY, NOW - 5 * DAY);
  await judged('ben', 'b4', NOW - 40 * DAY, NOW - 5 * DAY, 1);
}, 180_000);
afterAll(async () => { if (cleanup) await cleanup(); });

it('the organisation and department briefings', async () => {
  const { generateCioBriefing } = await import('@/lib/pulse/briefings/cio');
  const { generateDeptBriefing } = await import('@/lib/pulse/briefings/dept');
  await generateCioBriefing(START, END, 'm');
  await generateDeptBriefing('Finance', START, END, 'm');
  const [org, dept] = sent.splice(0);
  expect(org).toContain('Active users this month: 1\n');
  expect(org).toContain('Tasks Claude judged: 3\n');
  expect(org).toContain('1 person is the only one');
  expect(dept).toContain('Active users: 1\n');
  expect(dept).toContain('Tasks Claude judged: 3\n');
  expect(dept).toContain('the deepest work: 1');
});

it('who gets a weekly briefing', async () => {
  const { setConfigValue } = await import('@/lib/config');
  await setConfigValue('pulseWeeklyBriefingRun', JSON.stringify({ sunday: '2026-01-04', periodStart: START, periodEnd: END, failed: [], rejected: 0 }));
  const { runWeeklyBriefingJob } = await import('@/lib/pulse/briefings/weekly');
  expect(await runWeeklyBriefingJob({ now: new Date(NOW * 1000) })).toMatchObject({ users: 1, succeeded: 1 });
  expect(await sql.all(`SELECT scope_id FROM pulse_briefings WHERE scope_type = 'user'`)).toEqual([{ scope_id: 'ana' }]);
  sent.splice(0);
});

it("the report's Work Pulse section", async () => {
  const { buildCoworkPulseSection } = await import('@/lib/reports/cowork-pulse-sections');
  const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
  const md = await buildCoworkPulseSection(day(START), day(END));
  expect(md).toContain('Classified messages in window: 3.');
  expect(md).toContain('| Tier 1 | 0 | 0% |');
  expect(md).not.toContain('b4 (1)');
});

it('the Executive View', async () => {
  const { GET } = await import('@/app/api/pulse/cio/route');
  const { adoptionHero } = await (await GET(new NextRequest('http://localhost/api/pulse/cio'))).json();
  expect(adoptionHero).toMatchObject({ weeklyActive: 1, totalActive: 1, meaningfulWorkPct: 100, priorMeaningfulWorkPct: 75 });
});

it('the By product panel', async () => {
  const { buildByProduct } = await import('@/lib/pulse/cowork/by-product');
  const { total } = (await buildByProduct())!;
  expect(total).toMatchObject({ people: 1, sessions: 3, meaningfulPct: 100 });
});

it("writing everyone's briefing on request", async () => {
  // Ana typed this week. Ben typed 40 days ago and was judged this week.
  await sql.run('DELETE FROM pulse_briefings');
  const { POST } = await import('@/app/api/pulse/briefing/route');
  const res = await POST(new NextRequest('http://localhost/api/pulse/briefing', { method: 'POST', body: JSON.stringify({ type: 'all_users' }), headers: { 'content-type': 'application/json' } }));
  expect(res.status).toBe(200);
  expect(await sql.all(`SELECT scope_id FROM pulse_briefings WHERE scope_type = 'user'`)).toEqual([{ scope_id: 'ana' }]);
});

it("a team's six weeks", async () => {
  await sql.run(`UPDATE users SET team_id = 't1'`);
  await sql.run(`UPDATE cowork_messages SET occurred_at = ? WHERE user_id = 'ben'`, [NOW - 50 * DAY]);
  const { GET } = await import('@/app/api/pulse/team/[teamId]/route');
  const body = await (await GET(new NextRequest('http://localhost/api/pulse/team/t1'), { params: Promise.resolve({ teamId: 't1' }) })).json();
  expect(body.concentrationRisk.map((r: { user_id: string }) => r.user_id)).toEqual(['ana']);
});
