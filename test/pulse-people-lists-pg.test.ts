// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The "See who" lists behind Work Pulse's headline figures: each list is exactly
// the people its card counts (one row per person per product), on every view,
// and a contributor role sees its own department only.
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';

const session: { authenticated: boolean; role: string; email: string; department: string | null } = {
  authenticated: true, role: 'admin', email: 'me@test.com', department: null,
};
vi.mock('@/lib/auth/admin-auth', async (orig) => {
  const actual = await orig<typeof import('@/lib/auth/admin-auth')>();
  return { ...actual, getAdminSession: async () => ({ ...session }) };
});

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const { createTestDbClient } = await import('./helpers/db');
  const h = await createTestDbClient('postgres');
  cleanup = h.cleanup;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = h.client;
  const { schema } = await import('@/lib/db/schema');
  await client.insert(schema.users).values([
    { id: 'a', email: 'a@corp.com', display_name: 'Ada', department: 'Sales' },
    { id: 'b', email: 'b@corp.com', display_name: 'Ben', department: 'Sales' },
    { id: 'c', email: 'c@corp.com', display_name: 'Cy', department: 'Legal' },
    { id: 'd', email: 'd@corp.com', display_name: 'Dee', department: 'Legal' },
    { id: 'e', email: 'e@corp.com', display_name: 'Eve', department: 'Legal' },
    { id: 'f', email: 'f@corp.com', display_name: 'Fay', department: 'Sales' },
    { id: 'g', email: 'g@corp.com', display_name: 'Gus', department: 'Sales' },
    { id: 'h', email: 'h@corp.com', display_name: 'Hal', department: 'Sales', deactivated_at: NOW - DAY },
  ]);
  // [user, source, tier, count]: Ada deep on Claude, admin-only on ChatGPT; Ben admin-only on
  // Claude; Cy frontier on Claude; Dee frontier on ChatGPT.
  const work: Array<[string, string, number, number]> = [
    ['a', 'otel', 3, 6], ['a', 'chatgpt_chat', 1, 2], ['b', 'otel', 1, 5],
    ['c', 'otel', 3, 2], ['d', 'chatgpt_chat', 3, 4], ['g', 'otel', 1, 4], ['h', 'otel', 1, 9],
  ];
  let i = 0;
  for (const [user, source, tier, n] of work) {
    for (let k = 0; k < n; k++) {
      const id = `m${i++}`;
      await client.insert(schema.coworkMessages).values({
        id, session_id: `${source === 'otel' ? '' : 'chatgpt:'}s-${user}`, user_id: user, message_type: 'cowork_user_message',
        surface: 'cowork', source, occurred_at: NOW - 2 * DAY,
      });
      await client.insert(schema.pulseClassifications).values({
        cowork_message_id: id, user_id: user, tier, task_type: 'analysis', classifier_status: 'classified',
        classifier_confidence: 0.9, classifier_model: 'test', classified_at: NOW - 2 * DAY,
      });
    }
  }
  // Eve was active but nothing of hers has been judged. Fay's judged prompts are administrative,
  // but she did frontier work in a coding session.
  await client.insert(schema.coworkMessages).values({
    id: 'eve1', session_id: 's-e', user_id: 'e', message_type: 'cowork_user_message', surface: 'cowork', source: 'otel', occurred_at: NOW - 2 * DAY,
  });
  await client.insert(schema.coworkMessages).values({
    id: 'fay1', session_id: 's-f', user_id: 'f', message_type: 'cowork_user_message', surface: 'cowork', source: 'otel', occurred_at: NOW - 2 * DAY,
  });
  await client.insert(schema.pulseClassifications).values({
    cowork_message_id: 'fay1', user_id: 'f', tier: 1, task_type: 'analysis', classifier_status: 'classified',
    classifier_confidence: 0.9, classifier_model: 'test', classified_at: NOW - 2 * DAY,
  });
  await client.insert(schema.codeSessionStats).values({ session_id: 'code-f', user_id: 'f', first_at: NOW - 3 * DAY, last_at: NOW - 3 * DAY + 600, computed_at: NOW });
  await client.insert(schema.codeSessionClassifications).values({
    session_id: 'code-f', user_id: 'f', work_type: 'feature', tier: 3, confidence: 0.9, classifier_model: 'test', classified_at: NOW - 2 * DAY,
  });
  // A new way of working found in a Claude prompt, confirmed nine days ago or more, so inside the weekly bars.
  await client.insert(schema.pulseEvents).values({
    user_id: 'a', event_type: 'capability_creation', status: 'confirmed', title: 'New', cowork_message_id: 'm0', detected_at: NOW - 20 * DAY, confirmed_at: NOW - 9 * DAY,
  });
}, 120_000);

afterAll(async () => cleanup?.());

async function card(vendor: string) {
  const { GET } = await import('../app/api/pulse/org-summary/route');
  return (await (await GET(new NextRequest(`http://localhost/api/pulse/org-summary?vendor=${vendor}`))).json()).dashboard;
}
async function people(list: string, vendor: string) {
  const { GET } = await import('../app/api/pulse/people/route');
  const res = await GET(new NextRequest(`http://localhost/api/pulse/people?list=${list}&vendor=${vendor}`));
  return { status: res.status, body: await res.json() };
}

describe('See who lists', () => {
  it('match their cards on All, Claude and ChatGPT', async () => {
    for (const vendor of ['all', 'claude', 'openai']) {
      const d = await card(vendor);
      const { people: adminOnly, tooLittle } = (await people('admin-only', vendor)).body;
      const half = (await people('frontier-half', vendor)).body.people;
      expect(adminOnly.length).toBe(d.adminOnlyPeople);
      expect(tooLittle).toBe(d.tooLittlePeople);
      expect(half.length).toBe(d.frontierHalfPeople ?? 0);
    }
  });

  it('draws the new ways of working bars for the chosen product, as the number beside them', async () => {
    const bars = async (vendor: string) => { const d = await card(vendor); return [d.capabilityWeeks.reduce((a: number, b: number) => a + b, 0), d.capabilitiesRecent]; };
    expect(await bars('all')).toEqual([1, 1]);
    expect(await bars('claude')).toEqual([1, 1]);
    expect(await bars('openai')).toEqual([0, 0]);
  });

  it('says whether ChatGPT is there, so the page shows the product switch when its neighbours do', async () => {
    expect((await people('admin-only', 'claude')).body.openaiPresent).toBe(true);
  });

  it('names only people with judged tasks and no deeper work in any product, and counts the ones with too little to say apart', async () => {
    const adminOnly = (await people('admin-only', 'all')).body.people.map((p: { name: string; product: string }) => `${p.name}:${p.product}`).sort();
    expect(adminOnly).toEqual(['Ben:claude']);
    expect((await people('admin-only', 'all')).body.tooLittle).toBe(2); // Eve with nothing judged, Gus with four
    // Hal, who is deactivated, is in none of them. Ada and Fay do that work elsewhere.
    expect((await card('all')).elsewherePeople).toBe(2);
    // Ada only asked ChatGPT small questions, but her frontier work in Claude keeps her off this view too.
    expect((await people('admin-only', 'openai')).body.people).toEqual([]);
    const half = (await people('frontier-half', 'all')).body.people.map((p: { name: string; product: string }) => `${p.name}:${p.product}`).sort();
    expect(half).toEqual(['Ada:claude', 'Dee:openai']);
  });

  it('shows a contributor role its own department only, and refuses an unknown list', async () => {
    session.role = 'cowork'; session.department = 'Legal';
    try {
      const half = (await people('frontier-half', 'all')).body.people.map((p: { name: string }) => p.name).sort();
      expect(half).toEqual(['Cy', 'Dee']);
      expect((await people('nope', 'all')).status).toBe(400);
    } finally { session.role = 'admin'; session.department = null; }
  });
});
