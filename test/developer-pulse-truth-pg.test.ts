// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// My Developer Pulse: a colleague's page carries no token count or model mix (tokens at
// published prices give the spend away), and best work is never a script's run. And the model mix panel lists
// a dated and an undated id of one model once.
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import ModelMixBar from '@/components/pulse/code/ModelMixBar';
import { AUTOMATED_WORK_TYPE } from '@/lib/pulse/code/automated-runs';

(globalThis as { React?: typeof React }).React = React;

const session = { authenticated: true, role: 'admin', userId: 'a', email: 'asker@test.local', department: 'Engineering' as string | null };
vi.mock('@/lib/auth/admin-auth', async orig => ({ ...await orig<typeof import('@/lib/auth/admin-auth')>(), getAdminSession: async () => session }));

let sql: TestSql;
let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql;
  cleanup = t.cleanup;
  await sql.run("INSERT INTO users (id, email, department) VALUES ('asker', 'asker@test.local', 'Engineering'), ('dev', 'dev@test.local', 'Engineering')");
  for (const [id, model, tokens] of [['m1', 'claude-opus-5', 3000], ['m2', 'claude-haiku-4-5', 1000]] as const) {
    await sql.run(`INSERT INTO code_assistant_meta (id, session_id, user_id, model, input_tokens, output_tokens, cache_read_tokens, occurred_at) VALUES (?, 's1', 'dev', ?, ?, 0, 50000, ?)`, [id, model, tokens, NOW - 3600]);
  }
  for (const [id, kind, tier] of [['s1', 'feature', 2], ['bot', AUTOMATED_WORK_TYPE, 3]] as const) {
    await sql.run(`INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, 'dev', ?, ?, ?)`, [id, NOW - 7200, NOW - 3600, NOW]);
    await sql.run(`INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, classified_at) VALUES (?, 'dev', ?, ?, 1, 't', 'classified', ?)`, [id, kind, tier, NOW]);
  }
}, 200_000);
afterAll(async () => cleanup());
beforeEach(() => { session.role = 'admin'; });

const page = async () => {
  const { GET } = await import('@/app/api/pulse/code/me/route');
  const r = await GET(new NextRequest('http://localhost/api/pulse/code/me?userId=dev'));
  expect(r.status).toBe(200);
  return r.json();
};

describe('a person\u2019s Developer Pulse page', () => {
  it('gives an admin the tokens for each model', async () => {
    const d = await page();
    expect(d.modelMix[0]).toMatchObject({ model: 'claude-opus-5', input_tokens: 3000, cache_read_tokens: 50000 });
  });
  it('gives a colleague no token count anywhere, and no model mix', async () => {
    session.role = 'code';
    const d = await page();
    expect(d.spendHidden).toBe(true);
    expect(d.modelMix).toEqual([]);
    expect(d.sessions.length).toBeGreaterThan(0);
    expect(JSON.stringify(d)).not.toContain('_tokens');
  });
  it('never picks a script\u2019s run as best work', async () => {
    expect((await page()).bestSession.sessionId).toBe('s1');
  });
});

describe('ModelMixBar', () => {
  const html = (items: unknown[]) => renderToStaticMarkup(createElement(ModelMixBar as React.FC<{ items: unknown[] }>, { items }));
  it('lists one model once, whichever of its ids was used', () => {
    const out = html([
      { model: 'claude-haiku-4-5', input_tokens: 100, output_tokens: 0, turns: 1 },
      { model: 'claude-haiku-4-5-20251001', input_tokens: 300, output_tokens: 0, turns: 2 },
    ]);
    expect(out.match(/<tr/g)).toHaveLength(2); // the heading and one model
    expect(out).toContain('100%');
  });
});
