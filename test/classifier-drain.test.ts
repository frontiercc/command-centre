// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// End-to-end coverage for the classifier drain. House pattern: mock only
// @anthropic-ai/sdk, run the REAL runClassifierJob/runCodeClassifierJob
// against a real (temp) migrated DB via createTestDatabase() — never mock the job
// itself. One shared file-scope db/mock/hook setup serves every describe
// block below (including the pure-mechanics tests, which don't need it but
// aren't harmed by it): the integration tests read and write through the SAME
// real database connection that getTypedClient()'s singleton binds to, and
// that binding happens once, here, before any test in this file runs.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { drainJob, type DrainPassResult } from '@/lib/pulse/drain';
import { createTestDatabase } from './helpers/db';
import { seedUserSql } from './helpers/seed';
import type { TestSql } from './helpers/sql';

vi.mock('@anthropic-ai/sdk', () => {
  const mockCreate = vi.fn();
  return {
    default: vi.fn().mockImplementation(function () { return ({
      messages: { create: mockCreate },
    }); }),
    __mockCreate: mockCreate,
  };
});

async function getMockCreate() {
  const mod = await import('@anthropic-ai/sdk');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (mod as any).__mockCreate as ReturnType<typeof vi.fn>;
}

function apiResponse(text: string) {
  return { content: [{ type: 'text', text }] };
}

function classifiedResponseFor(ids: string[]) {
  return apiResponse(JSON.stringify(ids.map(id => ({
    event_id: id, tier: 1, task_type: 'summarisation',
    frontier_push_candidate: false, capability_creation_candidate: false, confidence: 0.9,
  }))));
}

let sql: TestSql;
let cleanup: () => Promise<void>;
let runClassifierJob: typeof import('@/lib/pulse/classifier').runClassifierJob;

const NOW = Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const testDb = await createTestDatabase();
  sql = testDb.sql;
  cleanup = testDb.cleanup;
  runClassifierJob = (await import('@/lib/pulse/classifier')).runClassifierJob;
});

afterAll(async () => cleanup());

beforeEach(async () => {
  await sql.exec(`
    DELETE FROM pulse_classifications;
    DELETE FROM cowork_messages;
    DELETE FROM users;
    DELETE FROM config WHERE key = 'anthropic_ai_api_key';
  `);
  await sql.run(`INSERT INTO config (key, value) VALUES ('anthropic_ai_api_key', 'sk-test-key')`);
  await seedUserSql(sql, 'user-1');
  (await getMockCreate()).mockReset();
});

async function seedCoworkMessage(id: string, occurredAt: number) {
  await sql.run(`
    INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_preview, occurred_at)
    VALUES (?, ?, 'user-1', 'cowork_user_message', 'cowork', 'test content', ?)
  `, [id, `sess-${id}`, occurredAt]);
}

describe('drainJob — pure mechanics', () => {
  it('drains a multi-batch queue to zero in one call', async () => {
    let remaining = 47; // two batches of 25 then a smaller one
    const runOnce = vi.fn(async (): Promise<DrainPassResult> => {
      const take = Math.min(25, remaining);
      remaining -= take;
      return { selected: take, classified: take, failed: 0 };
    });

    const result = await drainJob(runOnce, { budgetMs: 60_000 });

    expect(remaining).toBe(0);
    // Pass 1: selected 25 (classified 25, remaining 22) — nonzero, keeps going.
    // Pass 2: selected 22 (classified 22, remaining 0) — nonzero, keeps going.
    // Pass 3: selected 0 (nothing left) — the empty-queue check stops it here.
    expect(result.passes).toBe(3);
    expect(result.classified).toBe(47);
  });

  it('a routine one-row failure inside a batch does not stop the drain', async () => {
    let calls = 0;
    const runOnce = vi.fn(async (): Promise<DrainPassResult> => {
      calls++;
      if (calls === 1) return { selected: 25, classified: 24, failed: 1 };
      return { selected: 0, classified: 0, failed: 0 };
    });

    const result = await drainJob(runOnce, { budgetMs: 60_000 });

    expect(result.passes).toBe(2);
    expect(result.classified).toBe(24);
    expect(result.failed).toBe(1);
  });

  it('shouldContinue returning false stops the drain between passes', async () => {
    let calls = 0;
    const runOnce = vi.fn(async (): Promise<DrainPassResult> => {
      calls++;
      return { selected: 25, classified: 25, failed: 0 }; // pretend infinite backlog
    });

    const result = await drainJob(runOnce, {
      budgetMs: 60_000,
      shouldContinue: () => calls < 2,
    });

    expect(result.passes).toBe(2);
    expect(runOnce).toHaveBeenCalledTimes(2);
  });

  it('the budget stops a run mid-queue via the injected clock', async () => {
    let clock = 0;
    const runOnce = vi.fn(async (): Promise<DrainPassResult> => {
      clock += 25_000; // each pass "takes" 25s of injected time
      return { selected: 25, classified: 25, failed: 0 }; // infinite backlog
    });

    const result = await drainJob(runOnce, {
      budgetMs: 60_000,
      now: () => clock,
    });

    // Budget is checked BEFORE a pass starts: 0<60000 -> pass1 (clock=25000),
    // 25000<60000 -> pass2 (clock=50000), 50000<60000 -> pass3 (clock=75000),
    // 75000>=60000 -> stop before pass4.
    expect(result.passes).toBe(3);
  });
});

describe('drainJob — Cowork classifier integration', () => {
  it('an empty queue makes no Anthropic call', async () => {
    const mockCreate = await getMockCreate();

    const result = await drainJob(runClassifierJob, { budgetMs: 60_000 });

    expect(result.passes).toBe(1); // one pass ran, found nothing, selected:0 stopped it
    expect(result.classified).toBe(0);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('a wholly failed pass stops the drain and charges no attempt when Claude cannot be reached', async () => {
    await seedCoworkMessage('cw-1', NOW - 100);
    const mockCreate = await getMockCreate();
    mockCreate.mockRejectedValue(new Error('Network error'));

    const result = await drainJob(runClassifierJob, { budgetMs: 60_000 });

    expect(result.passes).toBe(1);
    expect(result.classified).toBe(0);
    expect(result.failed).toBe(1);
    expect(mockCreate).toHaveBeenCalledTimes(1);

    expect(result.apiError).toBe('Network error');
    expect(await sql.get(`SELECT 1 FROM pulse_classifications WHERE cowork_message_id = 'cw-1'`)).toBeUndefined();
  });

  it('a multi-batch queue drains to zero in one run', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `cw-${i + 1}`);
    for (const [i, id] of ids.entries()) await seedCoworkMessage(id, NOW - (3000 - i)); // strictly increasing occurred_at

    const mockCreate = await getMockCreate();
    mockCreate
      .mockResolvedValueOnce(classifiedResponseFor(ids.slice(0, 25))) // BATCH_SIZE=25, ordered occurred_at ASC
      .mockResolvedValueOnce(classifiedResponseFor(ids.slice(25, 30)));

    const result = await drainJob(runClassifierJob, { budgetMs: 60_000 });

    // Pass 1 takes all 30, in two calls. Pass 2 finds nothing and makes none.
    expect(result.passes).toBe(2);
    expect(result.classified).toBe(30);
    expect(result.failed).toBe(0);
    expect(mockCreate).toHaveBeenCalledTimes(2);

    const remaining = (await sql.get(`
      SELECT COUNT(*) as c FROM cowork_messages cm
      WHERE cm.id NOT IN (SELECT cowork_message_id FROM pulse_classifications WHERE classifier_status = 'classified')
    `)) as { c: number };
    expect(remaining.c).toBe(0);
  });
});

describe('a large backlog', () => {
  const answerAll = (seen: string[], pick: RegExp, item: (id: string) => object) => {
    let inFlight = 0;
    const peak = { most: 0 };
    return { peak, create: async (args: { messages: Array<{ content: string }> }) => {
      peak.most = Math.max(peak.most, ++inFlight);
      const ids = [...new Set([...args.messages[0].content.matchAll(pick)].map(m => m[1]))];
      seen.push(...ids);
      await new Promise(r => setTimeout(r, 60)); // longer than preparing the next batch, as a real call is
      inFlight--;
      return apiResponse(JSON.stringify(ids.map(item)));
    } };
  };

  it('grades 700 prompts once each, six calls at a time, and never two batches of one person at once', async () => {
    await sql.run(`INSERT INTO users (id, email) SELECT 'many-' || n, 'many-' || n || '@t.local' FROM generate_series(0, 39) n`);
    await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, content_preview, occurred_at)
      SELECT 'big-' || n, 'sess-' || n, 'many-' || (n % 40), 'cowork_user_message', 'cowork', 'test content', ? - n FROM generate_series(1, 700) n`, [NOW - 100]);
    const seen: string[] = [];
    const { peak, create } = answerAll(seen, /\b(big-\d+)\b/g, id => ({ event_id: id, tier: 2, task_type: 'analysis', frontier_push_candidate: false, capability_creation_candidate: false, confidence: 0.9 }));
    const being = new Set<number>(); // people whose prompts are being graded now
    let together = 0;
    (await getMockCreate()).mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      const people = [...new Set([...args.messages[0].content.matchAll(/\bbig-(\d+)\b/g)].map(m => Number(m[1]) % 40))];
      for (const p of people) { if (being.has(p)) together++; being.add(p); }
      const answer = await create(args);
      for (const p of people) being.delete(p);
      return answer;
    });
    const r = await drainJob(runClassifierJob, { budgetMs: 60_000 });
    expect(r).toMatchObject({ classified: 700, failed: 0, more: false });
    expect(together).toBe(0);
    expect(seen.length).toBe(700);
    expect(peak.most).toBeGreaterThan(2); // how many overlap depends on the machine; never more than six does not
    expect(peak.most).toBeLessThanOrEqual(6);
  });

  it('grades 700 coding sessions once each, and writes nothing for a session erased meanwhile', async () => {
    await sql.exec(`DELETE FROM code_session_classifications; DELETE FROM code_session_stats;`);
    await sql.run(`INSERT INTO code_session_stats (session_id, user_id, repo, git_branch, first_at, last_at, user_msg_count, assistant_turns, computed_at)
      SELECT 'big-' || n, 'user-1', 'my-app', 'main', ? - n, ? - n, 3, 5, ? FROM generate_series(1, 700) n`, [NOW - 7200, NOW - 3600, NOW]);
    const seen: string[] = [];
    const { peak, create } = answerAll(seen, /\b(big-\d+)\b/g, id => ({ session_id: id, tier: 2, work_type: 'feature', confidence: 0.9 }));
    let first = true;
    (await getMockCreate()).mockImplementation(async (args: { messages: Array<{ content: string }> }) => {
      if (first) { first = false; await sql.run(`DELETE FROM code_session_stats WHERE session_id = 'big-1'`); }
      return create(args);
    });
    const { runCodeClassifierJob: run } = await import('@/lib/pulse/code/classifier');
    const r = await drainJob(run, { budgetMs: 60_000 });
    expect(r).toMatchObject({ classified: 699, failed: 0 });
    expect(seen.length).toBe(700);
    expect(peak.most).toBeGreaterThan(2); // how many overlap depends on the machine; never more than six does not
    expect(peak.most).toBeLessThanOrEqual(6);
    expect(await sql.get(`SELECT 1 FROM code_session_classifications WHERE session_id = 'big-1'`)).toBeUndefined();
  });
});

let runCodeClassifierJob: typeof import('@/lib/pulse/code/classifier').runCodeClassifierJob;

beforeAll(async () => {
  runCodeClassifierJob = (await import('@/lib/pulse/code/classifier')).runCodeClassifierJob;
});

async function seedCodeSession(id: string) {
  const HOUR = 60 * 60;
  await sql.run(`
    INSERT INTO code_session_stats (session_id, user_id, repo, git_branch, first_at, last_at, user_msg_count, assistant_turns, computed_at)
    VALUES (?, 'user-1', 'my-app', 'main', ?, ?, 3, 5, ?)
  `, [id, NOW - 3 * HOUR, NOW - HOUR, NOW]);
}

describe('drainJob — Code classifier retry', () => {
  beforeEach(async () => {
    await sql.exec(`DELETE FROM code_session_classifications; DELETE FROM code_session_stats;`);
  });

  it('a Code failure is retried on the next run and excluded after five', async () => {
    await seedCodeSession('code-retry-1');
    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValue(apiResponse('not valid json'));

    // Simulate 5 separate scheduled runs, each hitting the same failing session.
    for (let i = 0; i < 5; i++) {
      await runCodeClassifierJob();
    }

    const row = (await sql.get(`SELECT attempts, status FROM code_session_classifications WHERE session_id = 'code-retry-1'`)) as { attempts: number; status: string };
    expect(row.attempts).toBe(5);
    expect(row.status).toBe('failed');

    // A 6th run must not re-select it — attempts >= 5 excludes it now.
    mockCreate.mockClear();
    const result = await runCodeClassifierJob();
    expect(result.selected).toBe(0);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('a session eligible for both final and finalise in the same run is processed exactly once', async () => {
    const HOUR = 60 * 60;
    // Seed a session already provisionally-failed, that has since gone
    // idle WITH new activity after the failed classification — this is
    // the exact overlap condition: it satisfies both final's retry-
    // admission (status=failed, attempts<5) and finalise's own condition
    // (provisional=1, idle, last_at > classified_at).
    await sql.run(`
      INSERT INTO code_session_stats (session_id, user_id, repo, git_branch, first_at, last_at, user_msg_count, assistant_turns, computed_at)
      VALUES ('code-overlap-1', 'user-1', 'my-app', 'main', ?, ?, 3, 5, ?)
    `, [NOW - 4 * HOUR, NOW - HOUR, NOW]);
    await sql.run(`
      INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, error, classified_at, provisional, attempts)
      VALUES ('code-overlap-1', 'user-1', 'other', 1, 0, 'claude-haiku-4-5-20251001', 'failed', 'prior failure', ?, 1, 1)
    `, [NOW - 2 * HOUR]); // classified_at is BEFORE last_at (NOW - HOUR) — "new activity since the failed attempt"

    const mockCreate = await getMockCreate();
    mockCreate.mockResolvedValue(apiResponse('not valid json')); // fails again — makes a double-call obvious via attempts

    await runCodeClassifierJob();

    const row = (await sql.get(`SELECT attempts, status FROM code_session_classifications WHERE session_id = 'code-overlap-1'`)) as { attempts: number; status: string };
    // Without the fix, this session is processed twice in one run and
    // attempts jumps from 1 to 3; with the fix, exactly once, to 2.
    expect(row.attempts).toBe(2);
    expect(row.status).toBe('failed');
    expect(mockCreate).toHaveBeenCalledTimes(1);
  });
});
