// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { detectPiiWithMatches } from '@/lib/pii/detect';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const emailMatch = (text: string) => detectPiiWithMatches(text).filter((m) => m.type === 'email');


describe('createPiiAlertsWithDedup', () => {
  let sql: TestSql;
  let cleanup: () => Promise<void>;
  let createPiiAlertsWithDedup: typeof import('@/lib/alerts/pii-alerts').createPiiAlertsWithDedup;

  beforeAll(async () => {
    const t = await createTestDatabase();
    sql = t.sql;
    cleanup = t.cleanup;
    // Dynamic import AFTER createTestDatabase resets the module cache.
    ({ createPiiAlertsWithDedup } = await import('@/lib/alerts/pii-alerts'));
  });
  afterAll(async () => cleanup());

  beforeEach(async () => {
    const now = Math.floor(Date.now() / 1000);
    await sql.run("DELETE FROM alerts WHERE user_id = 'dedup_test_user'");
    await sql.run("DELETE FROM users WHERE id = 'dedup_test_user'");
    // Create test user to satisfy foreign key constraint
    await sql.run(`
      INSERT INTO users (id, email, display_name, first_seen_at, last_seen_at)
      VALUES ('dedup_test_user', 'test@example.com', 'Test User', ?, ?)
    `, [now, now]);
  });

  it('creates alert on first delivery', async () => {
    await createPiiAlertsWithDedup('dedup_test_user', emailMatch('test@example.com'), 'test@example.com', 'msg-1', 'cowork');
    const count = (await sql.get<{ c: number }>(
      "SELECT COUNT(*) as c FROM alerts WHERE user_id = 'dedup_test_user'"
    ))!.c;
    expect(count).toBe(1);
  });

  it('skips duplicate within 24h', async () => {
    await createPiiAlertsWithDedup('dedup_test_user', emailMatch('test@example.com'), 'test@example.com', 'msg-1', 'cowork');
    await createPiiAlertsWithDedup('dedup_test_user', emailMatch('test@example.com'), 'test@example.com', 'msg-2', 'cowork');
    const count = (await sql.get<{ c: number }>(
      "SELECT COUNT(*) as c FROM alerts WHERE user_id = 'dedup_test_user'"
    ))!.c;
    expect(count).toBe(1);
  });

  const explanations = async () => (await sql.all<{ explanation: string }>(
    "SELECT explanation FROM alerts WHERE user_id = 'dedup_test_user' ORDER BY explanation")).map(r => r.explanation);

  it('raises one alert for each tool the same secret was pasted into, and names the tool', async () => {
    const raise = (surface: string, via?: string, product?: string) =>
      createPiiAlertsWithDedup('dedup_test_user', emailMatch('test@example.com'), 'test@example.com', 'msg-1', surface, via, product);
    for (let i = 0; i < 2; i++) {
      await raise('cowork');
      await raise('code');
      await raise('code', 'a Codex reply', 'Codex');
      await raise('cowork', 'ChatGPT Chat (OpenAI Compliance API)', 'ChatGPT Chat');
      await raise('cowork', undefined, 'Claude in Google Sheets');
    }
    expect(await explanations()).toEqual([
      'Email address found in a Claude Code prompt. Flagged automatically.',
      'Email address found in a Claude Cowork prompt. Flagged automatically.',
      'Email address found in a Claude in Google Sheets prompt. Flagged automatically.',
      'Email address found in a Codex reply. Flagged automatically.',
      'Email address found in a prompt via ChatGPT Chat (OpenAI Compliance API). Flagged automatically.',
    ]);
  });

  it('does not repeat an alert stored before alerts named the tool, on the same surface', async () => {
    await sql.run(`
      INSERT INTO alerts (id, user_id, alert_type, raw_evidence, generated_at, severity, title, explanation)
      VALUES ('no_product_01', 'dedup_test_user', 'policy', '{"pii_type":"email","surface":"cowork"}', ?, 'low', 'Test', 'Before')
    `, [Math.floor(Date.now() / 1000) - 3600]);
    const raise = (surface: string, product?: string) =>
      createPiiAlertsWithDedup('dedup_test_user', emailMatch('test@example.com'), 'test@example.com', 'msg-1', surface, undefined, product);
    await raise('cowork');
    await raise('cowork', 'Claude in Excel');
    expect(await explanations()).toEqual(['Before']);
    // Claude Code is certainly another tool.
    await raise('code');
    expect(await explanations()).toHaveLength(2);
  });

  it('creates new alert after 24h window expires', async () => {
    await sql.run(`
      INSERT INTO alerts (id, user_id, alert_type, raw_evidence, generated_at, severity, title, explanation)
      VALUES ('stale_01', 'dedup_test_user', 'policy', '{"pii_type":"email"}', ?, 'medium', 'Test', 'Test')
    `, [Math.floor(Date.now() / 1000) - 90000]);
    await createPiiAlertsWithDedup('dedup_test_user', emailMatch('new@example.com'), 'new@example.com', 'msg-3', 'cowork');
    const count = (await sql.get<{ c: number }>(
      "SELECT COUNT(*) as c FROM alerts WHERE user_id = 'dedup_test_user'"
    ))!.c;
    expect(count).toBe(2);
  });
});
