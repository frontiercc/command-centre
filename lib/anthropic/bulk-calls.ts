// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Many model calls at once, for the four jobs that read everyone's work: the two graders, the
 * first-time answer checks and use case matching. One call at a time, a large organisation's day
 * of work took longer than a day to read.
 *
 * Two pools, so that work other jobs wait for (GRADERS: the two graders, one after the other in the
 * scheduler's cycle) never waits behind long reads (READERS). The short calls people wait for
 * (queueAiCall, lib/ingestion/scheduler.ts) have their own queue and wait behind neither.
 */
export const CALLS_AT_ONCE = 6;

/** Passed with each call: a rate limit is waited out (the SDK follows Claude's retry-after) rather than ending the run. */
export const BULK_CALL_OPTIONS = { maxRetries: 4 } as const;

export interface CallPool {
  /** Runs fn once one of the pool's places is free. */
  withPlace<T>(fn: () => Promise<T>): Promise<T>;
}

function callPool(places: number): CallPool {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async withPlace(fn) {
      if (active < places) active++;
      else await new Promise<void>(resolve => waiting.push(resolve)); // whoever finishes hands its place over
      try {
        return await fn();
      } finally {
        const next = waiting.shift();
        if (next) next();
        else active--;
      }
    },
  };
}

export const GRADERS = callPool(CALLS_AT_ONCE);
export const READERS = callPool(CALLS_AT_ONCE);

// ─── What a failed call means ────────────────────────────────────────────────

function statusOf(err: unknown): number | undefined {
  return (err as { status?: number } | null)?.status;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The key, its permissions, its limits, its credit or the chosen model: never the fault of the work that was sent. No credit and a reached spend limit both come back as a 400. */
function isAccountError(err: unknown): boolean {
  const s = statusOf(err);
  return s === 401 || s === 402 || s === 403 || s === 404 || s === 429
    || /credit balance|billing|usage limit|model identifier/i.test(errorText(err));
}

/** Claude is away or overloaded, or cannot be reached. */
function isOutage(err: unknown): boolean {
  const s = statusOf(err);
  if (s !== undefined) return s >= 500;
  if (/timed? ?out/i.test(errorText(err))) return false; // one piece of work can cause this
  if (err instanceof Error && 'status' in err) return true; // the Anthropic client's error when no answer came at all
  return /connection error|network|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed/i.test(errorText(err));
}

/** Claude turned down what was sent (too long, not allowed). */
export function isRefusal(err: unknown): boolean {
  const s = statusOf(err);
  return (s === 400 || s === 413) && !isAccountError(err);
}

/** With no call answered, this many refusals mean something is wrong with every call, not with the work. */
const REFUSALS_BEFORE_STOP = 3;

export interface BulkFailure<B> { batch: B; error: unknown }
export interface BulkRun<B> {
  /** Calls Claude answered. */
  answered: number;
  failures: BulkFailure<B>[];
  /** Batches not read: out of time, switched off, or stopped by a failure. */
  unsent: B[];
  /** Calls that had not come back when time ran out. */
  givenUp: number;
}

/**
 * Whether a failed call counts as one of its work's limited tries. An outage, a rejected key, no
 * credit or a rate limit does not. A refusal does, and a call that never came back while others
 * did: work Claude cannot read must not be sent for ever.
 */
export function countsAsTry(run: BulkRun<unknown>, error: unknown): boolean {
  if (isAccountError(error) || isOutage(error)) return false;
  if (run.answered > 0) return true;
  return isRefusal(error) && run.failures.length < REFUSALS_BEFORE_STOP;
}

/** The failure to report, or undefined when the only ones were calls the work itself was to blame for while Claude answered others. No answer at all before time ran out is a failure too. */
export function runError(run: BulkRun<unknown>): string | undefined {
  const f = run.failures.find(x => run.answered === 0 || !countsAsTry(run, x.error));
  if (f) return errorText(f.error);
  return run.answered === 0 && run.givenUp > 0 ? 'Claude did not answer in time' : undefined;
}

// ─── Running ─────────────────────────────────────────────────────────────────

/** Batches any worker may take, in order. */
export function inTurn<B>(batches: B[]): B[][] {
  const queue = [...batches];
  return Array.from({ length: Math.min(CALLS_AT_ONCE, queue.length) }, () => queue); // one queue, shared
}

export interface BulkOptions {
  /** Asked just before each call is sent. */
  mayContinue?: () => boolean | Promise<boolean>;
  /** Ends the run even with calls in flight: they are given up, and their batches left for the next run. */
  signal?: AbortSignal;
}

/**
 * Asks Claude about each batch and saves each answer as it comes. Each queue is worked through in
 * order, one call at a time; several queues, or one shared by several places (inTurn), run at once.
 * A refused batch does not stop the others. Any other failed call stops new ones starting; calls
 * already sent are still saved. An error while saving is thrown once nothing is left in flight.
 */
export async function runBulkCalls<B, R>(
  pool: CallPool,
  queues: B[][],
  ask: (batch: B, signal?: AbortSignal) => Promise<R>,
  save: (batch: B, answer: R) => Promise<void>,
  { mayContinue = () => true, signal }: BulkOptions = {},
): Promise<BulkRun<B>> {
  const failures: BulkFailure<B>[] = [];
  const givenUp: B[] = [];
  let answered = 0, stop = false;
  let thrown: { error: unknown } | null = null; // a failed save or check: ours, not Claude's

  const worker = async (queue: B[]) => {
    while (!stop && queue.length > 0) {
      const sent = await pool.withPlace(async (): Promise<{ batch: B; answer: R } | null> => {
        // Waiting for a place takes time, so everything is checked after it.
        if (!stop && (signal?.aborted || !(await mayContinue()))) stop = true;
        if (stop || queue.length === 0) return null;
        const batch = queue.shift()!;
        try {
          const answer = await orGiveUp(ask(batch, signal), signal);
          answered++;
          return { batch, answer };
        } catch (error) {
          if (signal?.aborted) { givenUp.push(batch); stop = true; return null; }
          failures.push({ batch, error });
          if (!isRefusal(error) || (answered === 0 && failures.length >= REFUSALS_BEFORE_STOP)) stop = true;
          return null;
        }
      });
      if (sent) await save(sent.batch, sent.answer);
    }
  };
  await Promise.all(queues.map(q => worker(q).catch((error: unknown) => { thrown ??= { error }; stop = true; })));
  if (thrown) throw (thrown as { error: unknown }).error;
  return { answered, failures, unsent: [...givenUp, ...[...new Set(queues)].flat()], givenUp: givenUp.length };
}

/** The call's answer, or an error as soon as the signal says stop: the SDK does not cut short the wait before a retry. */
function orGiveUp<T>(call: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return call;
  return new Promise((resolve, reject) => {
    const giveUp = () => reject(new Error('Out of time'));
    if (signal.aborted) giveUp();
    signal.addEventListener('abort', giveUp, { once: true });
    call.then(resolve, reject).finally(() => signal.removeEventListener('abort', giveUp));
  });
}

export function inBatches<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Items cut into batches of `size`, in up to CALLS_AT_ONCE queues, with everything of one owner in
 * one queue and in its own order: for work that reads what was decided about the owner's earlier items.
 */
export function inOwnerQueues<T>(items: T[], size: number, ownerOf: (item: T) => string): T[][][] {
  const queues: T[][] = Array.from({ length: Math.min(CALLS_AT_ONCE, Math.ceil(items.length / size)) }, () => []);
  const queueOf = new Map<string, T[]>();
  for (const item of items) {
    const owner = ownerOf(item);
    let queue = queueOf.get(owner);
    if (!queue) {
      queue = queues.reduce((a, b) => (b.length < a.length ? b : a));
      queueOf.set(owner, queue);
    }
    queue.push(item);
  }
  return queues.filter(q => q.length > 0).map(q => inBatches(q, size));
}
