// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A database lost part way through a batch must fail the whole request, so the collector keeps the
// batch; a fault in one record must not. Then the same through the real receivers and route.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { isLostConnection } from '@/lib/db/lost-connection';

const state = vi.hoisted(() => ({ failOn: null as null | { call: number; error: Error }, calls: 0 }));
vi.mock('@/lib/auth/ingest-auth', () => ({ authenticateIngest: async () => ({ authenticated: true, isCollector: true, agentId: null }) }));
vi.mock('@/lib/otel/event-key', async (original) => {
  const real = await original<typeof import('@/lib/otel/event-key')>();
  return { ...real, claimOtelEvent: async (...a: Parameters<typeof real.claimOtelEvent>) => {
    state.calls++;
    if (state.failOn && state.calls === state.failOn.call) throw state.failOn.error;
    return real.claimOtelEvent(...a);
  } };
});

const withCode = (code: string, message = 'x') => Object.assign(new Error(message), { code });

describe('isLostConnection', () => {
  it('knows a lost or changing database, also inside a failed query', () => {
    for (const code of ['57P01', '57P03', '08006', '25006', '53300', 'ECONNREFUSED', 'ECONNRESET']) {
      expect(isLostConnection(withCode(code)), code).toBe(true);
      expect(isLostConnection(new Error('Failed query: insert', { cause: withCode(code) })), code).toBe(true);
    }
    expect(isLostConnection(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isLostConnection(new AggregateError([withCode('ECONNREFUSED')], ''))).toBe(true);
  });
  it('leaves a fault in the record, or anything else, alone', () => {
    for (const e of [withCode('23505'), withCode('22021'), withCode('57014'), new Error('bad email'), null, 'Connection terminated']) expect(isLostConnection(e)).toBe(false);
  });
});

describe('a batch whose database connection drops part way through', () => {
  let sql: TestSql; let cleanup: () => Promise<void>;
  beforeAll(async () => { ({ sql, cleanup } = await createTestDatabase()); });
  afterAll(async () => cleanup());

  const attr = (key: string, v: string) => ({ key, value: { stringValue: v } });
  const body = (service: string, tag: string) => JSON.stringify({ resourceLogs: [{
    resource: { attributes: [attr('service.name', service), attr('user.email', 'ana@example.com'), attr('user.id', 'inst-1')] },
    scopeLogs: [{ logRecords: [1, 2, 3].map(n => ({
      timeUnixNano: String((1_790_000_000 + n) * 1e9),
      attributes: [attr('event.name', 'user_prompt'), attr('session.id', `s-${tag}`), attr('prompt.id', `p-${tag}-${n}`), attr('prompt', `question ${n}`), attr('user.email', 'ana@example.com')],
    })) }],
  }] });
  const post = async (b: string) => (await import('@/app/api/otel/ingest/route')).POST(
    new NextRequest('http://localhost/api/otel/ingest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: b }));
  const stored = async (tag: string) => Number((await sql.get<{ n: number }>('SELECT COUNT(*) AS n FROM cowork_messages WHERE session_id = ?', [`s-${tag}`]))!.n);

  for (const service of ['cowork', 'claude-code']) {
    it(`${service}: answers 503, and the resend stores every prompt once`, async () => {
      state.calls = 0; state.failOn = { call: 2, error: new Error('Connection terminated unexpectedly') };
      expect((await post(body(service, service))).status).toBe(503);
      expect(await stored(service)).toBe(1);
      state.failOn = null;
      expect((await post(body(service, service))).status).toBe(200);
      expect(await stored(service)).toBe(3);
    });
    it(`${service}: one bad record still answers 200 and the rest are stored`, async () => {
      state.calls = 0; state.failOn = { call: 2, error: withCode('22021', 'invalid byte sequence') };
      expect((await post(body(service, `${service}-bad`))).status).toBe(200);
      expect(await stored(`${service}-bad`)).toBe(2);
      state.failOn = null;
    });
  }
});
