// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Security checks survive a restart: saved with the prompt, made once whichever Hub makes them,
// tried again when they fail, and gone with the prompt or the person.
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const made = vi.hoisted(() => ({ calls: [] as unknown[][], fail: 0, delayMs: 0 }));
const fake = vi.hoisted(() => (kind: string) => async (...args: unknown[]) => {
  if (made.delayMs) await new Promise(r => setTimeout(r, made.delayMs));
  if (made.fail > 0) { made.fail--; throw new Error('model down'); }
  made.calls.push([kind, ...args]);
});
vi.mock('@/lib/alerts/pii-alerts', () => ({ createPiiAlertsWithDedup: vi.fn(fake('pii')), createPiiAlerts: vi.fn() }));
vi.mock('@/lib/alerts/intent-alerts', () => ({ createIntentAlerts: vi.fn(fake('intent')) }));

let sql: TestSql;
let cleanup: () => Promise<void>;
let mod: typeof import('@/lib/alerts/alert-checks');
let withTx: typeof import('@/lib/db/with-tx').withTx;
let getTypedClient: typeof import('@/lib/db/client').getTypedClient;
beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  mod = await import('@/lib/alerts/alert-checks');
  ({ withTx } = await import('@/lib/db/with-tx'));
  ({ getTypedClient } = await import('@/lib/db/client'));
});
afterAll(async () => cleanup?.());

const NOW = Math.floor(Date.now() / 1000);
const PII = [{ type: 'nino', masked: 'AB****6C' }] as never;
const INTENT = [{ categoryId: 'data_exfiltration', categoryName: 'Data exfiltration', defaultSeverity: 'high', matchedPhrases: ['export all'] }] as never;

beforeEach(async () => {
  vi.clearAllMocks();
  Object.assign(made, { calls: [], fail: 0, delayMs: 0 });
  for (const t of ['alert_checks', 'error_events', 'cowork_messages', 'users']) await sql.run(`DELETE FROM ${t}`);
  await sql.run(`INSERT INTO users (id, email, source, first_seen_at, last_seen_at) VALUES ('u1', 'u1@test.local', 'otel', ?, ?)`, [NOW, NOW]);
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, occurred_at) VALUES ('m1', 's1', 'u1', 'cowork_user_message', ?)`, [NOW]);
});
const save = async (kind: 'pii' | 'intent' = 'pii', messageId = 'm1') => {
  const base = { messageId, userId: 'u1', surface: 'cowork' as const, text: 'the words\u0000 "quoted"' };
  await withTx(await getTypedClient(), tx => mod.saveAlertCheck(tx, kind === 'pii'
    ? { ...base, kind, matches: PII, via: 'a Claude reply', product: 'Claude in Word' } : { ...base, kind, matches: INTENT, product: 'Claude in Excel' }));
};
const waiting = async () => Number((await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM alert_checks'))!.n);

describe('saved security checks', () => {
  it('are made with everything they were saved with, then deleted', async () => {
    await save('pii'); await save('intent');
    expect((await mod.makeAlertChecks()).made).toBe(2);
    expect(made.calls).toContainEqual(['pii', 'u1', PII, 'the words\u0000 "quoted"', 'm1', 'cowork', 'a Claude reply', 'Claude in Word']);
    expect(made.calls).toContainEqual(['intent', 'u1', 'cowork', 'm1', 'the words\u0000 "quoted"', INTENT, 'Claude in Excel']);
    expect(await waiting()).toBe(0);
  });

  it('left by a Hub that stopped are made once its claim lapses, not before', async () => {
    await save();
    await sql.run('UPDATE alert_checks SET claimed_at = ?, attempts = 1', [NOW - 60]);
    expect((await mod.makeAlertChecks()).made).toBe(0);
    expect(await waiting()).toBe(1);
    await sql.run('UPDATE alert_checks SET claimed_at = ?', [NOW - 3600]);
    expect((await mod.makeAlertChecks()).made).toBe(1);
    expect(await waiting()).toBe(0);
  });

  it('are each made once when several workers run at the same time', async () => {
    made.delayMs = 5;
    for (let i = 0; i < 25; i++) {
      await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, occurred_at) VALUES (?, 's1', 'u1', 'cowork_user_message', ?)`, [`b${i}`, NOW]);
      await save('pii', `b${i}`);
    }
    await Promise.all([1, 2, 3, 4, 5].map(() => mod.makeAlertChecks()));
    expect(made.calls.map(c => c[4]).sort()).toEqual(Array.from({ length: 25 }, (_, i) => `b${i}`).sort());
  });

  it('keep their claim however long Claude takes', async () => {
    await save();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    try {
      let finish = () => {};
      const pii = await import('@/lib/alerts/pii-alerts');
      vi.mocked(pii.createPiiAlertsWithDedup).mockImplementationOnce(() => new Promise<void>(r => { finish = r; }));
      const slow = mod.makeAlertChecks();
      await vi.waitFor(() => expect(pii.createPiiAlertsWithDedup).toHaveBeenCalled());
      // Forty minutes, one renewal at a time.
      for (let i = 0; i < 8; i++) {
        vi.advanceTimersByTime(5 * 60 * 1000);
        const now = Math.floor(Date.now() / 1000);
        await vi.waitFor(async () => expect(Number((await sql.get<{ c: number }>('SELECT claimed_at AS c FROM alert_checks'))!.c)).toBeGreaterThanOrEqual(now - 5));
      }
      expect((await mod.makeAlertChecks()).made).toBe(0); // nobody else takes it
      finish();
      expect((await slow).made).toBe(1);
    } finally { vi.useRealTimers(); }
  });

  it('that fail are recorded and tried again, five times in all', async () => {
    made.fail = 5;
    await save();
    for (let i = 1; i <= mod.MAX_ATTEMPTS; i++) {
      expect((await mod.makeAlertChecks()).made).toBe(0);
      expect(await waiting()).toBe(i < mod.MAX_ATTEMPTS ? 1 : 0);
      await sql.run('UPDATE alert_checks SET claimed_at = 0');
    }
    const errors = await sql.all<{ message: string }>('SELECT message FROM error_events');
    expect(errors).toHaveLength(5);
    expect(errors[0].message).toBe('PII alert write failed: model down');
  });

  it('are not saved when the prompt is not stored', async () => {
    await save('pii', 'never-stored');
    await withTx(await getTypedClient(), async tx => {
      await mod.saveAlertCheck(tx, { kind: 'pii', messageId: 'm1', userId: 'u1', surface: 'cowork', text: 'x', matches: PII });
      throw new Error('undone');
    }).catch(() => {});
    expect(await waiting()).toBe(0);
  });

  it('go with the person when they are erased', async () => {
    await save();
    await (await import('@/lib/db/queries')).deleteUserData('u1');
    expect(await waiting()).toBe(0);
    expect((await mod.makeAlertChecks()).made).toBe(0);
  });
});
