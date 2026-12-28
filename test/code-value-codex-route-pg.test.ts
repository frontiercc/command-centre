// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse Value page with Codex: once Codex data exists and ChatGPT
// and Codex are shown, Codex's priced turns join the 30-day spend (and the
// annual spend behind the return estimate) and its commits join the measured
// commits, each part returned apart for the measured strip. Cost per commit
// and per session follow the view, like the Overview; cost per PR and per
// engaged hour stay Claude Code's. Hidden: the page reads as before.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import type { TestSql } from './helpers/sql';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import { seedUserSql } from './helpers/seed';

let sessionResult: { authenticated: boolean; role?: string; userId?: string; email?: string };
vi.mock('@/lib/auth/admin-auth', () => ({
  getAdminSession: vi.fn(() => sessionResult),
  canAccessOrgOverview: vi.fn((role: string | undefined) => role === 'admin'),
}));

let sql: TestSql;
let cleanup: () => Promise<void>;
let route: typeof import('../app/api/pulse/code/value/route');
let setConfigValue: typeof import('@/lib/config').setConfigValue;
let ORG_SCOPE_ID: string;

const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  route = await import('../app/api/pulse/code/value/route');
  ({ setConfigValue } = await import('@/lib/config'));
  ({ ORG_SCOPE_ID } = await import('@/lib/pulse/code/aggregator'));
  await seedUserSql(sql, 'user-1');
  await seedUserSql(sql, 'user-2');
});
afterAll(async () => cleanup());

beforeEach(async () => {
  sessionResult = { authenticated: true, role: 'admin', userId: 'admin-1', email: 'admin@example.com' };
  await sql.exec(`DELETE FROM code_assistant_meta; DELETE FROM code_metrics; DELETE FROM code_metrics_vendor;
    DELETE FROM codex_turns; DELETE FROM cowork_messages;
    DELETE FROM config WHERE key IN ('time_saved_min_per_commit', 'timeSavedMinPerCommit');`);
  await setConfigValue('codeValueEnabled', 'true');
  await setConfigValue('openaiShown', 'true');
  // Claude Code: 1M input tokens of claude-sonnet-5 = $2 in the last 30 days
  await sql.run(`INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, occurred_at)
    VALUES ('cam-1', 'user-1', 's-1', 'claude-sonnet-5', 1000000, ?)`, [NOW - DAY]);
  // Claude Code's own org row (code_metrics before the aggregator fills the vendor rows)
  await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, granularity, period_start, period_end, commit_count, pr_count,
      session_count, active_time_user_s, active_time_cli_s, spend_usd, computed_at)
    VALUES ('organisation', ?, 'rolling', ?, ?, 4, 1, 2, 0, 0, 2, ?)`, [ORG_SCOPE_ID, NOW - 7 * DAY, NOW, NOW]);
});

async function seedCodex() {
  // Codex: 1M uncached input tokens of gpt-6 = $2; and a Codex prompt, so Codex data exists
  await sql.run(`INSERT INTO codex_turns (id, user_id, session_id, model, started_at, uncached_input_tokens)
    VALUES ('ct-1', 'user-2', 'codex:s-2', 'gpt-6', ?, 1000000)`, [NOW - DAY]);
  await sql.run(`INSERT INTO cowork_messages (id, user_id, session_id, message_type, surface, source, occurred_at, ingested_at)
    VALUES ('cx-1', 'user-2', 'codex:s-2', 'code_user_message', 'code', 'codex', ?, ?)`, [NOW - DAY, NOW]);
  await sql.run(`INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, granularity, period_start, period_end, commit_count, computed_at)
    VALUES ('openai', 'organisation', ?, 'rolling', ?, ?, 3, ?)`, [ORG_SCOPE_ID, NOW - 7 * DAY, NOW, NOW]);
}

function get(vendor?: 'all' | 'claude' | 'openai') {
  return route.GET(new NextRequest(`http://localhost/api/pulse/code/value${vendor ? `?vendor=${vendor}` : ''}`));
}

describe('GET /api/pulse/code/value with Codex', () => {
  it('reads as before with no Codex data: no split, Claude Code only', async () => {
    const body = await (await get()).json();
    expect(body.split).toBeNull();
    expect(body.measured.spend30d).toBeCloseTo(2, 6);
    expect(body.measured.commitCount).toBe(4);
    expect(body.calibrations.annualSpend.value).toBeCloseTo(2 * 365 / 30, 6);
  });

  it('adds Codex spend and commits, returns the split', async () => {
    await seedCodex();
    const body = await (await get()).json();
    expect(body.measured.spend30d).toBeCloseTo(4, 6);
    expect(body.measured.commitCount).toBe(7);
    expect(body.calibrations.annualSpend.value).toBeCloseTo(4 * 365 / 30, 6);
    expect(body.split.claudeCode.commitCount).toBe(4);
    expect(body.split.claudeCode.spend30d).toBeCloseTo(2, 6);
    expect(body.split.codex.commitCount).toBe(3);
    expect(body.split.codex.spend30d).toBeCloseTo(2, 6);
    expect(body.split.codex.unpricedModels).toEqual([]);
    // No all-tools row yet: the view reads code_metrics, Claude Code's spend over its commits
    expect(body.measured.costPerCommit).toBeCloseTo(0.5, 6);
  });

  it('counts each person once in Active coding users, and in each tool on the split', async () => {
    await seedCodex();
    let body = await (await get()).json();
    expect(body.measured.activeUsers).toBe(2);
    expect(body.calibrations.teamSize.value).toBe(2);
    expect(body.split.claudeCode.activeUsers).toBe(1);
    expect(body.split.codex.activeUsers).toBe(1);
    // user-1 also uses Codex: counted in each tool, and once in the total.
    await sql.run(`INSERT INTO codex_turns (id, user_id, session_id, model, started_at, uncached_input_tokens)
      VALUES ('ct-2', 'user-1', 'codex:s-3', 'gpt-6', ?, 10)`, [NOW - DAY]);
    body = await (await get()).json();
    expect(body.split.codex.activeUsers).toBe(2);
    expect(body.measured.activeUsers).toBe(2);
    expect(body.calibrations.teamSize.value).toBe(2);
    // A Codex turn outside the 30 days does not count
    await sql.run(`INSERT INTO users (id, email, display_name) VALUES ('user-old', 'old@example.com', 'Old') ON CONFLICT DO NOTHING`);
    await sql.run(`INSERT INTO codex_turns (id, user_id, session_id, model, started_at) VALUES ('ct-old', 'user-old', 'codex:s-old', 'gpt-6', ?)`, [NOW - 40 * DAY]);
    expect((await (await get()).json()).measured.activeUsers).toBe(2);
  });

  it.each([
    // The figures 1.10.6 gives for two people and $4 of spend in 30 days.
    ['nothing set', {}, 2, 'from_data', 300_000, 'default'],
    ['team size set', { codeValueTeamSize: '10' }, 10, 'edited', 300_000, 'default'],
    ['cost set', { codeValueLoadedComp: '100000' }, 2, 'from_data', 100_000, 'edited'],
    ['both set', { codeValueTeamSize: '10', codeValueLoadedComp: '100000' }, 10, 'edited', 100_000, 'edited'],
  ] as const)('gives the same headline as before with %s', async (_name, set, team, teamFrom, cost, costFrom) => {
    await seedCodex();
    for (const [k, v] of Object.entries(set)) await setConfigValue(k as 'codeValueTeamSize', v);
    try {
      const { estimate: e, calibrations: c } = await (await get()).json();
      const spend = 4 * 365 / 30, value = team * 0.3 * cost;
      expect(c.teamSize).toEqual({ value: team, provenance: teamFrom });
      expect(c.loadedComp).toEqual({ value: cost, provenance: costFrom });
      expect(e.hasData).toBe(true);
      expect(e.valueAnnual).toBeCloseTo(value, 4);
      expect(e.netValue).toBeCloseTo(value - spend, 4);
      expect(e.returnMultiple).toBeCloseTo(value / spend, 4);
      expect(e.timeRecoveredHours).toBeCloseTo(team * 15 * 52 * 0.3, 4);
    } finally {
      await setConfigValue('codeValueTeamSize', '');
      await setConfigValue('codeValueLoadedComp', '');
    }
  });

  it('Time saved counts commits on the same basis as the Commits figure', async () => {
    await seedCodex();
    const body = await (await get()).json();
    const row = body.timeSaved.rows.find((r: { label: string }) => r.label === 'AI-assisted commits');
    expect(row.count).toBe(body.measured.commitCount);
    expect(row.count).toBe(7);
  });

  it('Observed signal stays Claude Code only: Codex commits have no engaged time to compare against', async () => {
    const { weekStarts } = await import('@/lib/pulse/period');
    const weeks = weekStarts(NOW - 7 * DAY, 6); // completed weeks, ascending
    for (let i = 0; i < 6; i++) {
      await sql.run(`INSERT INTO code_metrics (scope_type, scope_id, granularity, period_start, period_end, commit_count, active_time_user_s, computed_at)
        VALUES ('organisation', ?, 'week', ?, ?, 2, ?, ?)`, [ORG_SCOPE_ID, weeks[i], weeks[i] + 7 * DAY, (i + 1) * 100, NOW]);
    }
    expect((await (await get()).json()).observedLift.liftPct).toBeCloseTo(0, 6); // Claude Code alone: flat
    await seedCodex();
    // Codex commits in the three weeks with the most engaged time
    for (const i of [3, 4, 5]) {
      await sql.run(`INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, granularity, period_start, period_end, commit_count, computed_at)
        VALUES ('openai', 'organisation', ?, 'week', ?, ?, 2, ?)`, [ORG_SCOPE_ID, weeks[i], weeks[i] + 7 * DAY, NOW]);
    }
    expect((await (await get()).json()).observedLift.liftPct).toBeCloseTo(0, 6); // unchanged by Codex commits
  });

  it('names an unpriced Codex model and prices it to nothing, never $0-as-real', async () => {
    await seedCodex();
    await sql.exec(`UPDATE codex_turns SET model = 'no-such-model'`);
    const body = await (await get()).json();
    expect(body.split.codex.spend30d).toBeNull();
    expect(body.split.codex.unpricedModels).toEqual(['no-such-model']);
    expect(body.measured.spend30d).toBeCloseTo(2, 6);
  });

  it('follows the switch: Claude leaves Codex out, Codex leaves Claude Code out', async () => {
    await seedCodex();
    await sql.exec(`UPDATE code_metrics_vendor SET session_count = 5, spend_usd = 3 WHERE vendor = 'openai'`);

    const claude = await (await get('claude')).json();
    expect(claude.vendor).toBe('claude');
    expect(claude.split).toBeNull();
    expect(claude.measured.spend30d).toBeCloseTo(2, 6);
    expect(claude.measured.commitCount).toBe(4);
    expect(claude.measured.activeUsers).toBe(1);
    expect(claude.measured.prCount).toBe(1);

    const codex = await (await get('openai')).json();
    expect(codex.vendor).toBe('openai');
    expect(codex.split).toBeNull();
    expect(codex.measured.spend30d).toBeCloseTo(2, 6);
    expect(codex.measured.commitCount).toBe(3);
    expect(codex.measured.activeUsers).toBe(1);
    expect(codex.measured.sessionCount).toBe(5);
    // Codex sends no pull requests or engaged time: not measured, never 0.
    expect(codex.measured.prCount).toBeNull();
    expect(codex.measured.engagedHours).toBeNull();
    expect(codex.measured.costPerPr).toBeNull();
    expect(codex.measured.costPerEngagedHour).toBeNull();
    // Codex's own row spend over Codex's own commits and sessions.
    expect(codex.measured.costPerCommit).toBeCloseTo(1, 6);
    expect(codex.measured.costPerSession).toBeCloseTo(0.6, 6);
    expect(codex.observedLift).toBeNull();
    const rows = codex.timeSaved.rows.map((r: { label: string }) => r.label);
    expect(rows).toEqual(['AI-assisted commits']);
  });

  it('cost per commit and per session cover Claude Code and Codex on All, like the Overview; per PR and engaged hour stay Claude Code', async () => {
    await seedCodex();
    await sql.run(`INSERT INTO code_metrics_vendor (vendor, scope_type, scope_id, granularity, period_start, period_end, commit_count, pr_count,
        session_count, active_time_user_s, active_time_cli_s, spend_usd, computed_at)
      VALUES ('claude', 'organisation', ?, 'rolling', ?, ?, 4, 1, 2, 1800, 1800, 2, ?),
             ('all', 'organisation', ?, 'rolling', ?, ?, 7, 1, 4, 1800, 1800, 5, ?)`,
      [ORG_SCOPE_ID, NOW - 7 * DAY, NOW, NOW, ORG_SCOPE_ID, NOW - 7 * DAY, NOW, NOW]);
    const all = (await (await get('all')).json()).measured;
    // The Overview's figures: the all-tools row's spend over its commits and sessions.
    expect(all.costPerCommit).toBeCloseTo(5 / 7, 6);
    expect(all.costPerSession).toBeCloseTo(5 / 4, 6);
    expect(all.costPerPr).toBeCloseTo(2, 6);
    expect(all.costPerEngagedHour).toBeCloseTo(2, 6);
    const claude = (await (await get('claude')).json()).measured;
    expect(claude.costPerCommit).toBeCloseTo(0.5, 6);
    expect(claude.costPerSession).toBeCloseTo(1, 6);
  });

  it('leaves Codex out while ChatGPT and Codex are hidden', async () => {
    await seedCodex();
    await setConfigValue('openaiShown', 'false');
    const body = await (await get()).json();
    expect(body.split).toBeNull();
    expect(body.measured.spend30d).toBeCloseTo(2, 6);
    expect(body.measured.commitCount).toBe(4);
    expect(body.measured.activeUsers).toBe(1);
  });
});
