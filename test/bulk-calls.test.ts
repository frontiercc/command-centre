// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Many model calls at once (lib/anthropic/bulk-calls.ts): never more than
// CALLS_AT_ONCE in flight whoever asks, and what each kind of failure does.
import { describe, it, expect } from 'vitest';
import { CALLS_AT_ONCE, countsAsTry, GRADERS, inBatches, inOwnerQueues, inTurn, isRefusal, READERS, runBulkCalls, runError } from '@/lib/anthropic/bulk-calls';

const tick = (ms = 2) => new Promise(r => setTimeout(r, ms));
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });
const numbers = (n: number) => Array.from({ length: n }, (_, i) => i);
const nothing = async () => {};

describe('bulk calls', () => {
  it('sends every batch once, in order, with no more than CALLS_AT_ONCE in flight across two jobs', async () => {
    let inFlight = 0, most = 0;
    const started: number[] = [];
    const ask = async (n: number) => {
      started.push(n);
      most = Math.max(most, ++inFlight);
      await tick(1 + (n % 3));
      inFlight--;
      return n * 10;
    };
    const saved: number[] = [];
    const [a, b] = await Promise.all([
      runBulkCalls(READERS, inTurn(numbers(40)), ask, async (n, r) => { expect(r).toBe(n * 10); saved.push(n); }),
      runBulkCalls(READERS, inTurn(numbers(40).map(n => n + 100)), ask, async n => { saved.push(n); }),
    ]);
    expect(most).toBe(CALLS_AT_ONCE);
    expect([a.answered, b.answered]).toEqual([40, 40]);
    expect(saved.length).toBe(80);
    expect(new Set(saved).size).toBe(80);
    expect(started.filter(n => n < 100)).toEqual(numbers(40));
  });

  it('the graders never wait behind the long reads', async () => {
    let done = false;
    const slow = runBulkCalls(READERS, inTurn(numbers(12)), async () => tick(60), nothing).then(() => { done = true; });
    await runBulkCalls(GRADERS, inTurn(numbers(12)), async () => tick(1), nothing);
    expect(done).toBe(false);
    await slow;
  });

  it('gives up calls still out when the signal fires, and leaves their work for the next run', async () => {
    const t = Date.now();
    const saved: number[] = [];
    const run = await runBulkCalls(GRADERS, inTurn(numbers(20)), async n => { await tick(n < 3 ? 5 : 5000); return n; }, async n => { saved.push(n); }, { signal: AbortSignal.timeout(80) });
    expect(Date.now() - t).toBeLessThan(1000);
    expect(saved).toEqual([0, 1, 2]);
    expect(run.failures).toEqual([]);
    expect([...run.unsent].sort((a, b) => a - b)).toEqual(numbers(20).slice(3));
  });

  it('a spend limit reached part way through stops the run and is reported', async () => {
    const limit = () => Object.assign(new Error('You have reached your specified API usage limits.'), { status: 400 });
    let calls = 0;
    const run = await runBulkCalls(GRADERS, inTurn(numbers(24)), async n => { calls++; await tick(); if (n >= 3) throw limit(); return n; }, nothing);
    expect(calls).toBeLessThan(3 + 2 * CALLS_AT_ONCE);
    expect(run.failures.every(f => !countsAsTry(run, f.error))).toBe(true);
    expect(runError(run)).toMatch(/usage limits/);
  });

  it('says so when Claude does not answer at all', async () => {
    const run = await runBulkCalls(GRADERS, inTurn(numbers(8)), () => new Promise<number>(() => {}), nothing, { signal: AbortSignal.timeout(40) });
    expect(run).toMatchObject({ answered: 0, failures: [], givenUp: CALLS_AT_ONCE });
    expect(run.unsent).toHaveLength(8);
    expect(runError(run)).toBe('Claude did not answer in time');
  });

  it('a check that fails stops every worker before the error is thrown', async () => {
    let calls = 0, checks = 0;
    await expect(runBulkCalls(READERS, inTurn(numbers(40)), async () => { calls++; await tick(); }, nothing, { mayContinue: async () => { if (++checks > 8) throw new Error('database away'); return true; } })).rejects.toThrow('database away');
    const after = calls;
    await tick(20);
    expect(calls).toBe(after);
  });

  it('keeps each owner in one queue and in order, and does not split a short list', () => {
    const items = numbers(200).map(n => ({ n, who: `p${n % 17}` }));
    const queues = inOwnerQueues(items, 25, i => i.who);
    expect(queues.length).toBe(CALLS_AT_ONCE);
    expect(queues.flat(2).length).toBe(200);
    for (const who of new Set(items.map(i => i.who))) {
      const mine = queues.filter(q => q.flat().some(i => i.who === who));
      expect(mine.length).toBe(1);
      const ns = mine[0].flat().filter(i => i.who === who).map(i => i.n);
      expect(ns).toEqual([...ns].sort((a, b) => a - b));
    }
    expect(inOwnerQueues(items.slice(0, 20), 25, i => i.who).map(q => q.length)).toEqual([1]);
    expect(inOwnerQueues([] as typeof items, 25, i => i.who)).toEqual([]);
  });

  it('gives its place back when a call fails', async () => {
    await Promise.allSettled(numbers(20).map(() => READERS.withPlace(async () => { throw new Error('x'); })));
    let inFlight = 0, most = 0;
    await runBulkCalls(READERS, inTurn(numbers(20)), async () => { most = Math.max(most, ++inFlight); await tick(); inFlight--; }, nothing);
    expect(most).toBe(CALLS_AT_ONCE);
  });

  it('an outage stops new calls, keeps what was answered and reports what was not sent', async () => {
    const saved: number[] = [];
    const run = await runBulkCalls(READERS, inTurn(numbers(50)), async n => { await tick(); if (n >= 10) throw httpError(529); return n; }, async n => { saved.push(n); });
    expect(saved.sort((x, y) => x - y)).toEqual(numbers(10));
    expect(run.failures.length).toBeLessThanOrEqual(CALLS_AT_ONCE);
    expect(run.unsent.length).toBe(50 - 10 - run.failures.length);
  });

  it('one refused batch does not stop the others', async () => {
    const run = await runBulkCalls(READERS, inTurn(numbers(30)), async n => { await tick(); if (n === 4) throw httpError(400); return n; }, nothing);
    expect(run.answered).toBe(29);
    expect(run.failures.map(f => f.batch)).toEqual([4]);
    expect(run.unsent).toEqual([]);
  });

  it('every call refused stops the run early', async () => {
    let calls = 0;
    const run = await runBulkCalls(READERS, inTurn(numbers(50)), async () => { calls++; await tick(); throw httpError(400); }, nothing);
    expect(calls).toBeLessThan(CALLS_AT_ONCE + 3);
    expect(run.answered).toBe(0);
  });

  it('starts nothing once told to stop, and throws a failed save after the rest have finished', async () => {
    let calls = 0;
    const run = await runBulkCalls(READERS, inTurn(numbers(50)), async n => { calls++; await tick(); return n; }, nothing, { mayContinue: () => calls < 12 });
    expect(calls).toBeLessThanOrEqual(12 + CALLS_AT_ONCE);
    expect(run.unsent.length).toBe(50 - calls);

    let inFlight = 0;
    await expect(runBulkCalls(READERS, inTurn(numbers(20)), async n => { inFlight++; await tick(n); inFlight--; return n; }, async n => { if (n === 2) throw new Error('disk full'); })).rejects.toThrow('disk full');
    expect(inFlight).toBe(0);
  });

  it('counts a failed call against the work only when the work can be to blame', () => {
    const run = (answered: number, ...errors: unknown[]) => ({ answered, failures: errors.map(error => ({ batch: 0, error })), unsent: [], givenUp: 0 });
    const refused = httpError(400), timedOut = new Error('Request timed out.');
    const noCredit = Object.assign(new Error('400 Your credit balance is too low to access the Anthropic API.'), { status: 400 });
    const atLimit = Object.assign(new Error('400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.'), { status: 400 });
    // Refused: must not be sent for ever, unless every call is refused.
    expect(countsAsTry(run(0, refused), refused)).toBe(true);
    expect(countsAsTry(run(5, refused), refused)).toBe(true);
    expect(countsAsTry(run(0, refused, refused, refused), refused)).toBe(false);
    // Never came back, while others did.
    expect(countsAsTry(run(5, timedOut), timedOut)).toBe(true);
    expect(countsAsTry(run(0, timedOut), timedOut)).toBe(false);
    // Never the key, the credit, the rate limit or an outage, whether or not others were answered.
    for (const e of [noCredit, atLimit, new Error('Connection error.'), ...[401, 402, 403, 404, 429, 500, 503, 529].map(httpError)]) {
      expect(countsAsTry(run(0, e), e), e.message).toBe(false);
      expect(countsAsTry(run(5, e), e), e.message).toBe(false);
      expect(runError(run(5, refused, e)), e.message).toBe(e.message);
    }
    expect(isRefusal(noCredit)).toBe(false);
    // One bad batch among good ones is not a failed run.
    expect(runError(run(5, refused))).toBeUndefined();
    expect(runError(run(0, refused))).toBe('HTTP 400');
  });

  it('cuts a list into batches', () => {
    expect(inBatches(numbers(5), 2)).toEqual([[0, 1], [2, 3], [4]]);
    expect(inBatches([], 2)).toEqual([]);
  });
});
