// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse's hourly figures: a person's, taken from one read of everybody's, are the same as
// asking for that person alone, in every window.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';

const PEOPLE = ['ana', 'ben', 'cat', 'dee', 'nobody'];
const WINDOWS: Array<[number, number | undefined]> = [[0, undefined], [500, undefined], [200, 700], [900, 901]];
let cleanup: () => Promise<void>;
let client: Awaited<ReturnType<typeof import('@/lib/db/client').getTypedClient>>;

beforeAll(async () => {
  const t = await createTestDatabase();
  cleanup = t.cleanup;
  client = await (await import('@/lib/db/client')).getTypedClient();
  for (const id of PEOPLE) await t.sql.run('INSERT INTO users (id, email) VALUES (?, ?)', [id, `${id}@t.local`]);
  const metrics = [['active_time.total', 'user'], ['active_time.total', 'cli'], ['lines_of_code.count', 'added'], ['lines_of_code.count', 'removed'], ['pull_request.count', null], ['code_edit_tool.decision', 'accept'], ['code_edit_tool.decision', 'reject']];
  let n = 0;
  for (const [p, person] of ['ana', 'ben', 'cat'].entries()) {
    await t.sql.run('INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, ?, 1, 1000, 1)', [`s-${person}`, person]);
    for (let at = 50; at < 1000; at += 90 + p * 17) {
      const [name, type] = metrics[n % metrics.length];
      n++;
      await t.sql.run('INSERT INTO code_otel_metrics (id, user_id, session_id, metric_name, type, value, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [`m${n}`, person, `s-${person}`, `claude_code.${name}`, type, 1.4 * n, at]);
      await t.sql.run('INSERT INTO cowork_skill_invocations (id, user_id, session_id, skill_name, invocation_type, occurred_at) VALUES (?, ?, ?, ?, ?, ?)', [`k${n}`, person, n % 5 === 0 ? 'not-a-code-session' : `s-${person}`, 'review', n % 3 === 0 ? 'agent_chained' : 'user_typed', at]);
      await t.sql.run('INSERT INTO codex_turns (id, user_id, session_id, model, started_at, uncached_input_tokens, cached_input_tokens, output_tokens, openai_cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [`c${n}`, person, `codex:${person}`, n % 4 === 0 ? null : n % 4 === 1 ? 'no-such-model' : 'gpt-5.5', at, 1000 * n, 500 * n, 100 * n, 0.01 * n]);
    }
  }
  // Only a model with no price, so spend is not known rather than nothing.
  await t.sql.run(`INSERT INTO codex_turns (id, user_id, session_id, model, started_at, output_tokens) VALUES ('d1', 'dee', 'codex:dee', 'no-such-model', 600, 5)`);
});
afterAll(async () => { await cleanup(); });

describe('windowFigures', () => {
  it.each(WINDOWS)('from %i to %s, everyone gets what asking for them alone gives', async (start, end) => {
    const { windowFigures } = await import('@/lib/pulse/code/aggregator/window-figures');
    const { otelMetricsForUsers, skillLeverageForUsers } = await import('@/lib/pulse/code/aggregator/scope-metrics');
    const { codexSpend } = await import('@/lib/openai/spend');
    const { getCodeModelRates } = await import('@/lib/pulse/code/rates');
    const rates = await getCodeModelRates();
    const figures = windowFigures(client, rates);
    for (const id of PEOPLE) {
      expect(await figures.otel('user', [id], start, end), id).toEqual(await otelMetricsForUsers([id], start, end));
      expect(await figures.skill('user', [id], start, end), id).toEqual(await skillLeverageForUsers(client, [id], start, end));
      const [mine, alone] = [await figures.codex('user', [id], start, end), await codexSpend({ since: start, until: end, userIds: [id] }, rates)];
      expect({ ...mine, usd: null }, id).toEqual({ ...alone, usd: null });
      if (alone.usd === null) expect(mine.usd, id).toBeNull(); else expect(mine.usd, id).toBeCloseTo(alone.usd, 9);
    }
    const some = ['ana', 'cat'];
    expect(await figures.otel('function', some, start, end)).toEqual(await otelMetricsForUsers(some, start, end));
  });
});
