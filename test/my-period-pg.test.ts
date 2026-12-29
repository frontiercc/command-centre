// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// My Pulse and Departments' period figures on Postgres (lib/pulse/my-period.ts): the quarter is
// the last 13 weeks to now, and "What you produced" counts Claude Cowork's saved files, what Claude
// Chat's replies made and the files ChatGPT's replies listed, following the vendor switch.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { TestSql } from './helpers/sql';
import { createTestDatabase } from './helpers/db';
import { weekStart } from '@/lib/pulse/period';

let sql: TestSql;
let cleanup: () => Promise<void>;
let judge: (id: string, user: string, tier: number) => Promise<unknown>;
const DAY = 86400;
// Wednesday 12 November 2025, 15:30 UTC.
const NOW = Date.UTC(2025, 10, 12, 15, 30) / 1000;
const MONDAY = weekStart(NOW);

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  const t = MONDAY - 2 * DAY; // last week
  await sql.run(`INSERT INTO users (id, email, display_name, first_seen_at, last_seen_at) VALUES ('me', 'me@example.com', 'Me', ?, ?)`, [t, t]);
  await sql.run(`INSERT INTO users (id, email, display_name, first_seen_at, last_seen_at) VALUES ('other', 'o@example.com', 'Other', ?, ?)`, [t, t]);
  const prompt = (id: string, session: string, user: string, surface: string, source: string, at: number, output: string | null = null) =>
    sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_full, output_name, occurred_at)
             VALUES (?, ?, ?, 'cowork_user_message', ?, ?, 'Do the work', ?, ?)`, [id, session, user, surface, source, output, at]);
  judge = (id: string, user: string, tier: number) =>
    sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at)
             VALUES (?, ?, ?, 'analysis', 0.9, 'm', ?)`, [id, user, tier, NOW]);
  // Claude Cowork: a saved report last week, and a judged task this week.
  await prompt('cw-1', 'cw-s1', 'me', 'cowork', 'otel', t, 'board-note.docx');
  await judge('cw-1', 'me', 2);
  await prompt('cw-2', 'cw-s2', 'me', 'cowork', 'otel', MONDAY + DAY);
  await judge('cw-2', 'me', 2);
  // Claude Chat: a reply that made a spreadsheet.
  await prompt('ch-1', 'ch-s1', 'me', 'chat', 'compliance', t);
  await sql.run(`INSERT INTO chat_assistant_meta (id, conversation_id, user_id, artifacts_count, generated_files_count, output_names, occurred_at)
                 VALUES ('am-1', 'ch-s1', 'me', 0, 1, 'forecast.xlsx', ?)`, [t + 60]);
  // ChatGPT: a reply that listed a deck.
  await prompt('gw-1', 'chatgpt:w1', 'me', 'cowork', 'chatgpt_work', t);
  await sql.run(`INSERT INTO openai_replies (id, user_id, session_id, source, model, files_count, file_names, occurred_at)
                 VALUES ('chatgpt-reply:r1', 'me', 'chatgpt:w1', 'chatgpt_work', 'gpt-5.5', 1, 'pitch.pptx', ?)`, [t + 60]);
  // Someone else's reply: not counted.
  await sql.run(`INSERT INTO chat_assistant_meta (id, conversation_id, user_id, artifacts_count, generated_files_count, output_names, occurred_at)
                 VALUES ('am-2', 'ch-other', 'other', 1, 0, 'Their plan', ?)`, [t]);
}, 120_000);
afterAll(async () => cleanup());

const build = async (vendor: 'all' | 'claude' | 'openai', period: 'week' | 'quarter' = 'quarter') => {
  const { buildMyPeriod } = await import('@/lib/pulse/my-period');
  return buildMyPeriod({ userId: 'me', department: null, vendor, nowS: NOW, period, showHumanTime: false, humanTimeOn: false });
};

describe('buildMyPeriod', () => {
  it('reads the quarter as the last 13 weeks to now, so this week counts', async () => {
    const q = await build('all');
    expect(q.end).toBe(NOW);
    expect(q.start).toBe(NOW - 13 * 7 * DAY);
    expect(q.realWork.now).toBe(2);
    // The week still ends now, so this week's task counts there.
    const w = await build('all', 'week');
    expect(w.end).toBe(NOW);
    expect(w.realWork.now).toBe(2);
  });

  it('counts what every product produced, following the switch', async () => {
    const all = (await build('all')).produced;
    expect(all.files).toBe(3);
    expect(all.byKind).toEqual(expect.arrayContaining([
      { kind: 'Reports', files: 1 }, { kind: 'Spreadsheets', files: 1 }, { kind: 'Presentations', files: 1 },
    ]));
    expect(all.sessions).toBe(4);
    expect((await build('claude')).produced.files).toBe(2);
    expect((await build('openai')).produced.files).toBe(1);
  });

  it('counts every tool colleagues use that this person has not tried, and lists the top three', async () => {
    const t = MONDAY - 2 * DAY;
    await sql.run(`INSERT INTO users (id, email) VALUES ('c1', 'c1@example.com'), ('c2', 'c2@example.com')`);
    let n = 0;
    for (const who of ['c1', 'c2']) {
      for (const skill of ['board-pack', 'close-check', 'rota-plan', 'tender-draft']) {
        await sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, surface, source, occurred_at)
          VALUES (?, ?, ?, ?, 'cowork', 'otel', ?)`, [`sk-${++n}`, `t-${who}`, who, skill, t]);
      }
      await sql.run(`INSERT INTO cowork_mcp_invocations (id, session_id, user_id, mcp_server, mcp_tool, surface, source, occurred_at)
        VALUES (?, ?, ?, 'ledger', 'read', 'cowork', 'otel', ?)`, [`mc-${++n}`, `t-${who}`, who, t]);
    }
    const q = await build('claude');
    expect(q.colleagueTools).toHaveLength(3);
    expect(q.untriedTools).toEqual({ skills: 4, connectors: 1 });

    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ColleagueToolsPanel } = await import('@/components/pulse/MyPulsePanels');
    const html = renderToStaticMarkup(createElement(ColleagueToolsPanel, { q, who: { you: true, name: 'Me' }, department: 'Finance', period: 'quarter' }));
    expect(html).toContain('4 skills and 1 connector');
  });

  it('counts a colleague once for a tool, whichever products they used it in', async () => {
    const t = MONDAY - 2 * DAY;
    await sql.run(`INSERT INTO users (id, email) VALUES ('d1', 'd1@example.com'), ('d2', 'd2@example.com')`);
    const use = (id: string, who: string, source: string, skill: string) => sql.run(`INSERT INTO cowork_skill_invocations (id, session_id, user_id, skill_name, surface, source, occurred_at)
      VALUES (?, ?, ?, ?, 'cowork', ?, ?)`, [id, `s-${id}`, who, skill, source, t]);
    // One colleague, two products: not a skill two colleagues use.
    await use('both-1', 'd1', 'otel', 'solo-skill');
    await use('both-2', 'd1', 'chatgpt_work', 'solo-skill');
    // Two colleagues, one of them on both products.
    await use('duo-1', 'd1', 'otel', 'duo-skill');
    await use('duo-2', 'd1', 'chatgpt_work', 'duo-skill');
    await use('duo-3', 'd2', 'otel', 'duo-skill');
    const before = await build('claude');
    const q = await build('all');
    await sql.run(`DELETE FROM cowork_skill_invocations WHERE skill_name IN ('solo-skill', 'duo-skill')`);
    expect(q.untriedTools.skills).toBe(before.untriedTools.skills); // duo-skill in both, solo-skill in neither
    expect(q.colleagueTools.every(c => c.people === 2)).toBe(true);
    expect(q.colleagueTools.map(c => c.name)).not.toContain('solo-skill');
  });

  it('counts each person in a department once, whichever products they used', async () => {
    await judge('gw-1', 'me', 1);
    const { buildMyPeriod } = await import('@/lib/pulse/my-period');
    const dept = await buildMyPeriod({ userIds: ['me'], department: null, vendor: 'all', nowS: NOW, period: 'quarter', showHumanTime: false, humanTimeOn: false });
    expect(dept.people).toEqual({ deep: 1, active: 1, adminOnly: 0, tooLittle: 0, elsewhere: 0, deactivated: 0 });
    await sql.run(`DELETE FROM pulse_classifications WHERE cowork_message_id = 'gw-1'`);
  });

  it('splits the people with judged tasks into parts that always add up', async () => {
    const { splitJudgedPeople } = await import('@/lib/pulse/admin-only-people');
    const at = MONDAY - 2 * DAY;
    // Every mix of what somebody did in Claude, in ChatGPT and in a coding session, active or since deactivated.
    const claude = [[0, 0], [1, 0], [4, 0], [5, 0], [1, 1], [6, 1]], gpt = [[0, 0], [2, 0], [5, 0], [1, 1]];
    const ids: string[] = [];
    const jobs: Array<() => Promise<unknown>> = [];
    claude.forEach((c, i) => gpt.forEach((g, j) => [false, true].forEach(coded => [false, true].forEach(off => {
      const id = `mix-${i}-${j}-${coded}-${off}`;
      ids.push(id);
      jobs.push(async () => {
        await sql.run('INSERT INTO users (id, email, deactivated_at) VALUES (?, ?, ?)', [id, `${id}@example.com`, off ? NOW : null]);
        for (const [source, [shallow, deep]] of [['otel', c], ['chatgpt_chat', g]] as const) {
          for (let k = 0; k < shallow + deep; k++) {
            const m = `${id}-${source}-${k}`;
            await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at) VALUES (?, ?, ?, 'cowork_user_message', 'cowork', ?, ?)`, [m, `${id}-${source}`, id, source, at]);
            await judge(m, id, k < shallow ? 1 : 3);
          }
        }
        if (coded) {
          await sql.run('INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, ?, ?, ?, ?)', [id, id, at, at + 60, NOW]);
          await sql.run(`INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, classified_at) VALUES (?, ?, 'feature', 3, 0.9, 'm', ?)`, [id, id, NOW]);
        }
      });
    }))));
    for (const job of jobs) await job();
    const q = { start: NOW - 91 * DAY, end: NOW };
    const add = (p: { deep: number; adminOnly: number; tooLittle: number; elsewhere: number; deactivated: number }) => p.deep + p.adminOnly + p.tooLittle + p.elsewhere + p.deactivated;
    for (const vendor of ['all', 'claude', 'openai'] as const) {
      const whole = await splitJudgedPeople({ ...q, vendor, userIds: ids });
      expect(add(whole), vendor).toBe(whole.active);
      expect(Math.min(whole.deep, whole.adminOnly, whole.tooLittle, whole.elsewhere, whole.deactivated), vendor).toBeGreaterThan(0);
      for (let n = 1; n < ids.length; n += 7) {
        const some = await splitJudgedPeople({ ...q, vendor, userIds: ids.slice(0, n) });
        expect(add(some)).toBe(some.active);
      }
    }
    // Deep in Claude and shallow in ChatGPT is deep in the All view, not "in another product".
    const both = await splitJudgedPeople({ ...q, vendor: 'all', userIds: ['mix-5-1-false-false'] });
    expect(both).toEqual({ active: 1, deep: 1, adminOnly: 0, tooLittle: 0, elsewhere: 0, deactivated: 0 });
    await sql.run(`DELETE FROM pulse_classifications WHERE user_id LIKE 'mix-%'`);
    await sql.run(`DELETE FROM code_session_classifications WHERE user_id LIKE 'mix-%'`);
  }, 240_000);

  it('makes no comparison where nothing was judged', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { WorkPanel } = await import('@/components/pulse/MyPulsePanels');
    const q = await build('claude');
    const panel = (all: number) => renderToStaticMarkup(createElement(WorkPanel, {
      q: { ...q, realWork: { ...q.realWork, now: 0, all, deptAverage: 71 } }, product: 'Claude', who: { you: false, name: 'Adrian' },
      period: 'quarter', onPeriod: () => {}, onDrill: () => {}, drill: null, reviewHref: null,
    }));
    expect(panel(0)).not.toContain('average person');
    expect(panel(4)).toContain('Fewer than the average person');
  });

  it('says who has no judged tasks, for the period and product shown', async () => {
    const { createElement } = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { PeoplePanel } = await import('@/components/pulse/MyPulsePanels');
    const person = (id: string, deep: number, all: number) => ({
      id, display_name: id, email: `${id}@example.com`, deep, all, share: all > 0 ? deep / all : null, topTierThisWeek: null, lastActive: null,
    });
    const html = renderToStaticMarkup(createElement(PeoplePanel, {
      rows: [person('Ada', 2, 4), person('Maya', 0, 0)], dept: 'Finance', period: 'week', product: 'ChatGPT',
    }));
    expect(html).toContain('This week · ChatGPT · 2 people');
    expect(html).toContain('Maya has no judged tasks this week.');
    expect(html).not.toContain('handed over nothing');
  });

  it("sets a department's share beside the rest of the organisation's, not a scaled count", async () => {
    const t = MONDAY - 2 * DAY;
    for (const [id, tier] of [['o1', 2], ['o2', 1], ['o3', 1]] as const) {
      await sql.run(`INSERT INTO users (id, email, display_name) VALUES (?, ?, ?)`, [id, `${id}@example.com`, id]);
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, occurred_at)
                     VALUES (?, ?, ?, 'cowork_user_message', 'cowork', 'otel', ?)`, [`m-${id}`, `s-${id}`, id, t]);
      await sql.run(`INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classified_at)
                     VALUES (?, ?, ?, 'analysis', 0.9, 'm', ?)`, [`m-${id}`, id, tier, NOW]);
    }
    const { buildMyPeriod } = await import('@/lib/pulse/my-period');
    const dept = await buildMyPeriod({ userIds: ['me'], department: null, vendor: 'claude', nowS: NOW, period: 'quarter', showHumanTime: false, humanTimeOn: false });
    // The rest of the organisation: 1 of 3 judged tasks meaningful or frontier.
    expect(dept.realWork.orgShare).toBeCloseTo(1 / 3, 6);
    expect(dept.realWork.deptAverage).toBeNull();
    // A person's page keeps the per-person department average and has no organisation share.
    expect((await build('claude')).realWork.orgShare).toBeUndefined();
  });
});
