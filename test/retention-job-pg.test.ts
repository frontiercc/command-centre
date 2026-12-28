// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The scheduled clean-up records a failed archive as a failure and waits an hour
// before trying again; only one clean-up runs at a time. The app's pool is held to
// one connection throughout, a supported setting the lock must not starve.
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase } from './helpers/db';

let fail = false;
let uploads = 0;
vi.mock('@/lib/archive/factory', () => ({
  createProvider: vi.fn(async () => ({
    upload: vi.fn(async () => { uploads++; if (fail) throw new Error('bucket unreachable'); }),
  })),
}));
vi.mock('@/lib/auth/admin-auth', async (original) => ({ ...(await original<object>()), requireAdmin: vi.fn(async () => ({ userId: 'a', role: 'admin' })) }));

const NOW = Math.floor(Date.UTC(2026, 5, 15, 12, 0, 0) / 1000);
let sql: Awaited<ReturnType<typeof createTestDatabase>>['sql'];
let cleanup: () => Promise<void>;

beforeAll(async () => {
  vi.stubEnv('CCC_PG_POOL_MAX', '1');
  ({ sql, cleanup } = await createTestDatabase());
}, 120_000);
afterAll(async () => { vi.unstubAllEnvs(); await cleanup(); }, 120_000);

beforeEach(async () => {
  fail = false;
  uploads = 0;
  vi.useFakeTimers({ toFake: ['Date'], now: NOW * 1000 });
  await sql.run('TRUNCATE job_runs, error_events, alerts, config');
  const { setConfigValue } = await import('@/lib/config');
  for (const [k, v] of [['archiveEnabled', 'true'], ['archiveProvider', 's3'], ['archiveBucket', 'b'], ['retentionLastRun', ''], ['systemHealthAlertsEnabled', 'true']] as const) await setConfigValue(k, v);
});
afterEach(() => { vi.useRealTimers(); });

/** One scheduler cycle's worth: the job, recorded as the scheduler records it. */
async function cycle(atMinutes: number) {
  vi.setSystemTime((NOW + atMinutes * 60) * 1000);
  const { runJob } = await import('@/lib/ingestion/job-runs');
  const { runRetentionJob } = await import('@/lib/retention/job');
  await runJob('retention_cleanup', 'Retention cleanup', () => runRetentionJob());
}
const recorded = () => sql.get(`SELECT last_error, consecutive_failures, last_succeeded_at FROM job_runs WHERE job_name = 'retention_cleanup'`);

describe('a clean-up that fails', () => {
  it('is recorded, raises the alert, and is not tried again for an hour', async () => {
    fail = true;
    await cycle(0);
    expect(uploads).toBe(1);
    expect(await recorded()).toMatchObject({ consecutive_failures: 1, last_succeeded_at: null, last_error: 'Archive failed, so nothing was deleted: bucket unreachable' });
    const { runSystemHealthAlerts } = await import('@/lib/alerts/system-health-alerts');
    await runSystemHealthAlerts(NOW);
    expect(await sql.all('SELECT title FROM alerts')).toEqual([{ title: 'Scheduled job failing: Retention cleanup' }]);

    await cycle(1);
    await cycle(59);
    expect(uploads).toBe(1);
    await cycle(61);
    expect(uploads).toBe(2);
    expect(await recorded()).toMatchObject({ consecutive_failures: 2 });

    fail = false;
    await cycle(122);
    expect(await recorded()).toMatchObject({ consecutive_failures: 0 });
    // Done for the day.
    const done = uploads;
    await cycle(200);
    expect(uploads).toBe(done);
  });

  it('"Run cleanup now" tries at once, and clears the failure when it works', async () => {
    fail = true;
    await cycle(0);
    fail = false;
    vi.setSystemTime((NOW + 300) * 1000);
    const { POST } = await import('@/app/api/retention/run/route');
    const res = await POST(new NextRequest('http://localhost/api/retention/run', { method: 'POST' }));
    expect(res.status).toBe(200);
    expect((await res.json()).archive_error).toBeUndefined();
    await cycle(6);
    expect(await recorded()).toMatchObject({ consecutive_failures: 0 });
  });

  it('a delete that fails waits an hour too', async () => {
    await sql.exec(`CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER refuse BEFORE DELETE ON otel_ingested_events FOR EACH STATEMENT EXECUTE FUNCTION refuse()`);
    try {
      await cycle(0);
      expect(await recorded()).toMatchObject({ consecutive_failures: 1, last_error: expect.stringContaining('refused') });
      const tried = uploads;
      await cycle(30);
      expect(uploads).toBe(tried);
      await cycle(61);
      expect(uploads).toBeGreaterThan(tried);
    } finally {
      await sql.exec('DROP TRIGGER refuse ON otel_ingested_events; DROP FUNCTION refuse()');
    }
  });
});

describe('one clean-up at a time', () => {
  it('a second one is turned away, and a third runs once the first has ended', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    const { POST } = await import('@/app/api/retention/run/route');
    const click = () => POST(new NextRequest('http://localhost/api/retention/run', { method: 'POST' }));
    let release!: (yes: boolean) => void;
    let waiting!: () => void;
    const reached = new Promise<void>(r => { waiting = r; });
    const first = runRetentionCleanup({ beforeDelete: () => { waiting(); return new Promise(r => { release = r; }); } });
    await reached;

    const second = await click();
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'A clean-up is already running.', running: true });
    // The daily job leaves it alone too, and records no failure.
    await cycle(0);
    expect(await recorded()).toBeUndefined();

    release(true);
    await first;
    expect((await click()).status).toBe(200);
  });

  it('a late record is copied even when the pool has one connection', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    const result = await runRetentionCleanup({ beforeDelete: async () => {
      await sql.run(`INSERT INTO otel_events (id, tool_input, occurred_at, ingested_at) VALUES ('late', '{"a":1}', ${NOW - 200 * 86400}, ${NOW})`);
      return true;
    } });
    expect(result.archive_error).toBeUndefined();
    expect(result.archived?.otel_rows).toBe(1);
  });

  it('no "retention has not run" alert while one is running', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    const { runSystemHealthAlerts } = await import('@/lib/alerts/system-health-alerts');
    await sql.run(`INSERT INTO job_runs (job_name, last_succeeded_at, consecutive_failures) VALUES ('retention_cleanup', ${NOW - 30 * 3600}, 0)`);
    let during = -1;
    await runRetentionCleanup({ beforeDelete: async () => { during = await runSystemHealthAlerts(NOW); return true; } });
    expect(during).toBe(0);
    expect(await runSystemHealthAlerts(NOW)).toBe(1);
  });

  it('the lock is asked after while held, and a connection that stops answering is given up on in seconds', async () => {
    const { withRetentionLock } = await import('@/lib/retention/lock');
    // A stand-in for a firewall: passes everything on, then silently nothing.
    let silent = false;
    let asked = 0;
    const db = new URL(process.env.DATABASE_URL!);
    const sockets: Socket[] = [];
    const proxy = createServer((from) => {
      const to = connect(Number(db.port || 5432), db.hostname);
      sockets.push(from, to);
      for (const s of [from, to]) s.on('error', () => {});
      from.on('data', d => { asked++; if (!silent) to.write(d); });
      to.on('data', d => { if (!silent) from.write(d); });
    });
    await new Promise<void>(r => proxy.listen(0, '127.0.0.1', r));
    const direct = process.env.DATABASE_URL;
    db.hostname = '127.0.0.1';
    const through = new URL(db); through.port = String((proxy.address() as AddressInfo).port);
    process.env.DATABASE_URL = through.toString();
    try {
      const started = performance.now();
      await withRetentionLock(async (stillHeld) => {
        expect(await stillHeld()).toBe(true);
        const before = asked;
        await new Promise(r => setTimeout(r, 400));
        expect(asked).toBeGreaterThan(before + 2);
        silent = true;
        // An answer already on its way back when the line went quiet still counts; the next question gets none.
        await stillHeld();
        expect(await stillHeld()).toBe(false);
        // Lost is lost, even if the network comes back.
        silent = false;
        expect(await stillHeld()).toBe(false);
        silent = true;
      }, 50);
      expect(performance.now() - started).toBeLessThan(20_000);
    } finally {
      process.env.DATABASE_URL = direct;
      sockets.forEach(s => s.destroy());
      await new Promise(r => proxy.close(r));
    }
  });

  it('stops before deleting when told to, or when the lock was lost', async () => {
    const { runRetentionCleanup } = await import('@/lib/retention/cleanup');
    const { RETENTION_LOCK_ID } = await import('@/lib/retention/lock');
    const old = NOW - 200 * 86400;
    await sql.run(`INSERT INTO otel_events (id, tool_input, occurred_at) VALUES ('old', '{"a":1}', ${old})`);
    await expect(runRetentionCleanup({ beforeDelete: async () => false })).rejects.toMatchObject({ reason: 'scheduler_stopped' });
    await expect(runRetentionCleanup({ beforeDelete: async () => {
      await sql.run(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND (classid::bigint << 32 | objid::bigint) = ${RETENTION_LOCK_ID}`);
      return true;
    } })).rejects.toThrow('nothing was deleted');
    expect(await sql.get(`SELECT tool_input IS NOT NULL AS kept FROM otel_events WHERE id = 'old'`)).toEqual({ kept: true });
  });
});
