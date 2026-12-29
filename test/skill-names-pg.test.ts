// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A skill used without its name takes the name on the model calls it made, and only where there is
// no doubt which skill those calls belong to. POSTGRES ONLY.
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql;
let cleanup: () => Promise<void>;
let fillSkillNames: typeof import('@/lib/library/skill-names').fillSkillNames;

const NOW = Math.floor(Date.now() / 1000);
const T = NOW - 5 * 86400;
let n = 0;

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  fillSkillNames = (await import('@/lib/library/skill-names')).fillSkillNames;
  await sql.run(`INSERT INTO users (id, email) VALUES ('u1', 'u1@example.com')`);
});
afterAll(async () => cleanup());
beforeEach(async () => {
  for (const t of ['cowork_skill_invocations', 'cowork_messages', 'code_assistant_meta']) await sql.run(`DELETE FROM ${t}`);
  await sql.run(`DELETE FROM skill_library_entries WHERE name <> 'docx'`);
  await sql.run(`DELETE FROM config WHERE key = 'skill_names_last_run'`);
});

async function use(id: string, at: number, opts: { name?: string; prompt?: string | null; surface?: string; session?: string } = {}) {
  await sql.run(`INSERT INTO cowork_skill_invocations (id, user_id, session_id, skill_name, occurred_at, prompt_id, source, surface) VALUES (?, 'u1', ?, ?, ?, ?, 'otel', ?)`,
    [id, opts.session ?? 's1', opts.name ?? 'custom_skill', at, opts.prompt === undefined ? 'p1' : opts.prompt, opts.surface ?? 'cowork']);
}
async function call(at: number, skill: string | null, opts: { prompt?: string; surface?: string; session?: string; agent?: string } = {}) {
  const id = `c${++n}`;
  if (opts.surface === 'code') {
    await sql.run(`INSERT INTO code_assistant_meta (id, user_id, session_id, prompt_id, skill_name, source, occurred_at) VALUES (?, 'u1', ?, ?, ?, 'otel', ?)`,
      [id, opts.session ?? 's1', opts.prompt ?? 'p1', skill, at]);
  } else {
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, prompt_id, skill_name, agent_name, occurred_at) VALUES (?, ?, 'u1', 'cowork_api_request', 'cowork', 'otel', ?, ?, ?, ?)`,
      [id, opts.session ?? 's1', opts.prompt ?? 'p1', skill, opts.agent ?? null, at]);
  }
}
const nameOf = async (id: string) => (await sql.get<{ skill_name: string }>('SELECT skill_name FROM cowork_skill_invocations WHERE id = ?', [id]))!.skill_name;

describe('a skill used without its name', () => {
  it('takes the name on its model calls, past uses included, and appears on the Board', async () => {
    await call(T - 1, null);
    await use('a', T);
    await call(T + 2, 'quarterly-pack');
    await call(T + 9, 'quarterly-pack');
    expect(await fillSkillNames(NOW)).toEqual({ looked: 1, named: 1 });
    expect(await nameOf('a')).toBe('quarterly-pack');
    expect(await sql.get(`SELECT source, is_published FROM skill_library_entries WHERE name = 'quarterly-pack'`)).toEqual({ source: 'org', is_published: 0 });
  });

  it('does the same for Claude Code', async () => {
    await use('a', T, { surface: 'code' });
    await call(T + 2, 'release-notes', { surface: 'code' });
    await call(T + 2, 'not-this-product');
    await fillSkillNames(NOW);
    expect(await nameOf('a')).toBe('release-notes');
  });

  it('counts as Anthropic’s prefixed skill once that one has been seen', async () => {
    await sql.run(`INSERT INTO skill_library_entries (name, type, surface, source, is_published, created_at, updated_at) VALUES ('anthropic-skills:docs', 'skill', 'cowork', 'org', 0, 1, 1)`);
    await use('a', T);
    await call(T + 1, 'docs');
    await fillSkillNames(NOW);
    expect(await nameOf('a')).toBe('anthropic-skills:docs');
    expect(await sql.get(`SELECT COUNT(*)::int AS n FROM skill_library_entries WHERE name = 'docs'`)).toEqual({ n: 0 });
  });

  describe('two spellings of one skill', () => {
    const entry = (name: string, author: string | null = null) => sql.run(
      `INSERT INTO skill_library_entries (name, type, surface, source, is_published, author_user_id, created_at, updated_at) VALUES (?, 'skill', 'cowork', 'org', 0, ?, 1, 1)`, [name, author]);

    it('count as one in Cowork, whether the plain one is already on the Board or already stored', async () => {
      await entry('anthropic-skills:docs');
      await entry('docs');
      await use('a', T);
      await call(T + 1, 'docs');
      await use('stored', T - 50 * 86400, { name: 'docs', session: 's2' });
      await fillSkillNames(NOW);
      expect([await nameOf('a'), await nameOf('stored')]).toEqual(['anthropic-skills:docs', 'anthropic-skills:docs']);
    });

    it('are joined when the prefixed one is only seen later', async () => {
      await use('a', T);
      await call(T + 1, 'pack');
      await fillSkillNames(NOW);
      expect(await nameOf('a')).toBe('pack');
      await entry('anthropic-skills:pack');
      await fillSkillNames(NOW + 3700);
      expect(await nameOf('a')).toBe('anthropic-skills:pack');
    });

    it('stay apart once somebody has claimed the plain one', async () => {
      await entry('anthropic-skills:learn');
      await entry('learn', 'u1');
      await use('a', T);
      await call(T + 1, 'learn');
      await use('stored', T, { name: 'learn', session: 's2' });
      await fillSkillNames(NOW);
      expect([await nameOf('a'), await nameOf('stored')]).toEqual(['learn', 'learn']);
    });

    it.each([
      ['claimed by somebody since erased', `is_published = 1`],
      ['kept to one department', `department = 'Legal'`],
    ])('stay apart when the plain one is %s', async (_, set) => {
      await entry('anthropic-skills:policy');
      await entry('policy');
      await sql.run(`UPDATE skill_library_entries SET ${set} WHERE name = 'policy'`);
      await use('a', T);
      await call(T + 1, 'policy');
      await use('stored', T, { name: 'policy', session: 's2' });
      await fillSkillNames(NOW);
      expect([await nameOf('a'), await nameOf('stored')]).toEqual(['policy', 'policy']);
    });

    it('join when the plain one is Anthropic’s own', async () => {
      await entry('anthropic-skills:pdf');
      await entry('pdf');
      await sql.run(`UPDATE skill_library_entries SET is_published = 1, source = 'anthropic' WHERE name = 'pdf'`);
      await use('stored', T, { name: 'pdf' });
      await fillSkillNames(NOW);
      expect(await nameOf('stored')).toBe('anthropic-skills:pdf');
    });

    it('stay apart in Claude Code, where the plain one can be a skill of its own', async () => {
      await entry('anthropic-skills:code-review');
      await entry('code-review');
      await use('code', T, { surface: 'code' });
      await call(T + 1, 'code-review', { surface: 'code' });
      await use('stored', T, { name: 'code-review', surface: 'code', session: 's2' });
      await use('cowork', T, { session: 's3' });
      await call(T + 1, 'code-review', { session: 's3' });
      await fillSkillNames(NOW);
      expect([await nameOf('code'), await nameOf('stored'), await nameOf('cowork')]).toEqual(['code-review', 'code-review', 'anthropic-skills:code-review']);
    });

    it('leave other prefixes alone', async () => {
      await entry('sales:docs');
      await entry('docs');
      await use('stored', T, { name: 'docs' });
      await fillSkillNames(NOW);
      expect(await nameOf('stored')).toBe('docs');
    });
  });

  it('tells two skills in one prompt apart by when each was used', async () => {
    await use('a', T);
    await call(T + 1, 'first');
    await call(T + 9, null);
    await use('b', T + 10);
    await call(T + 11, 'second');
    await fillSkillNames(NOW);
    expect([await nameOf('a'), await nameOf('b')]).toEqual(['first', 'second']);
  });

  it.each(['third-party', 'custom', 'custom_skill'])('stays unnamed when Claude sent %s there too', async (placeholder) => {
    await use('a', T);
    await call(T + 1, placeholder);
    await fillSkillNames(NOW);
    expect(await nameOf('a')).toBe('custom_skill');
  });

  it('stays unnamed when there is any doubt', async () => {
    // Two names after it.
    await use('two', T, { prompt: 'p2', session: 's2' });
    await call(T + 1, 'x', { prompt: 'p2', session: 's2' });
    await call(T + 2, 'third-party', { prompt: 'p2', session: 's2' });
    // An earlier skill, from the prompt before, still running.
    await call(T - 5, 'earlier', { prompt: 'p0', session: 's3' });
    await use('still', T, { prompt: 'p3', session: 's3' });
    await call(T + 1, 'earlier', { prompt: 'p3', session: 's3' });
    // The same, with a call that named no skill in between.
    await call(T - 5, 'earlier', { prompt: 'p7', session: 's7' });
    await call(T - 1, null, { prompt: 'p7', session: 's7' });
    await use('hidden', T, { prompt: 'p7', session: 's7' });
    await call(T + 1, 'earlier', { prompt: 'p7', session: 's7' });
    // The call that started it ended in the same second, named for the skill before.
    await call(T, 'starter', { prompt: 'p8', session: 's8' });
    await use('started', T, { prompt: 'p8', session: 's8' });
    // Only a subagent's call names a skill.
    await use('agent', T, { prompt: 'p9', session: 's9' });
    await call(T + 1, 'agents-own', { prompt: 'p9', session: 's9', agent: 'Explore' });
    // Started together with another skill, a second apart: the calls after could be either's.
    await use('foo', T, { name: 'foo', prompt: 'p10', session: 's10' });
    await use('together', T + 1, { prompt: 'p10', session: 's10' });
    await call(T + 3, 'foo', { prompt: 'p10', session: 's10' });
    // The next skill came with no prompt of its own.
    await use('cut', T, { prompt: 'p11', session: 's11' });
    await use('next', T + 2, { name: 'bar', prompt: null, session: 's11' });
    await call(T + 3, 'bar', { prompt: 'p11', session: 's11' });
    // Two used in the same second.
    await use('tie1', T, { prompt: 'p4', session: 's4' });
    await use('tie2', T, { prompt: 'p4', session: 's4' });
    await call(T + 1, 'y', { prompt: 'p4', session: 's4' });
    // The name is only on calls made before it, or for another prompt.
    await call(T - 1, 'z', { prompt: 'p5', session: 's5' });
    await use('before', T, { prompt: 'p5', session: 's5' });
    await call(T + 1, 'z', { prompt: 'p6', session: 's5' });
    // No prompt to go by.
    await use('noprompt', T, { prompt: null });
    expect((await fillSkillNames(NOW))!.named).toBe(0);
    for (const id of ['two', 'still', 'hidden', 'started', 'agent', 'together', 'cut', 'tie1', 'tie2', 'before', 'noprompt']) expect(await nameOf(id), id).toBe('custom_skill');
  });

  it('leaves a name that was sent alone', async () => {
    await use('a', T, { name: 'sent' });
    await call(T + 1, 'other');
    await fillSkillNames(NOW);
    expect(await nameOf('a')).toBe('sent');
  });

  it('waits an hour for the calls to arrive, runs hourly, and looks again for two days', async () => {
    await use('new', NOW - 600);
    await call(NOW - 590, 'late');
    expect(await fillSkillNames(NOW)).toEqual({ looked: 0, named: 0 });
    expect(await fillSkillNames(NOW + 600)).toBeNull();
    expect(await fillSkillNames(NOW + 3700)).toEqual({ looked: 1, named: 1 });
    expect(await nameOf('new')).toBe('late');
  });

  it('works through more than one batch', async () => {
    await sql.run(`INSERT INTO cowork_skill_invocations (id, user_id, session_id, skill_name, occurred_at, prompt_id, source) SELECT 'b' || g, 'u1', 'bs' || g, 'custom_skill', ${T}, 'bp' || g, 'otel' FROM generate_series(1, 1201) g`);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, prompt_id, skill_name, occurred_at) SELECT 'bm' || g, 'bs' || g, 'u1', 'cowork_api_request', 'cowork', 'otel', 'bp' || g, 'bulk', ${T} + 1 FROM generate_series(1, 1201) g`);
    expect(await fillSkillNames(NOW)).toEqual({ looked: 1201, named: 1201 });
  });
});
