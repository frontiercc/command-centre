// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Prompt text that must not outlast its prompt, reach a role without it, or be read without a record.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { detectPii, detectPiiWithMatches, redactPii } from '@/lib/pii/detect';

const h = vi.hoisted(() => ({ logged: [] as Array<{ resource: string; action: string; actorEmail: string }> }));
vi.mock('@/lib/audit/log', async (o) => ({ ...(await o<object>()), logAccess: async (e: { resource: string; action: string; actorEmail: string }) => { h.logged.push(e); } }));

const NOW = Math.floor(Date.now() / 1000), DAY = 86400;
let sql: TestSql, cleanup: () => Promise<void>, admin: string;
const get = (url: string, token: string) => new NextRequest(`http://localhost${url}`, { headers: { cookie: `ccc_session=${token}`, host: 'localhost' } });

beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
  const a = await createAdminUser({ email: 'adm@x.test', passwordHash: 'x', role: 'admin' });
  admin = (await createSession({ userId: a.id, expiresAt: NOW + 3600 })).token;
  await sql.run("INSERT INTO users (id, email, display_name, department) VALUES ('ben', 'ben@x.test', 'Ben', 'Sales')");
}, 120_000);
afterAll(async () => cleanup?.());
beforeEach(() => { h.logged.length = 0; });

async function prompt(id: string, surface: string, days: number, session = `s-${id}`) {
  await sql.run(`INSERT INTO cowork_messages (id, session_id, user_id, message_type, surface, source, content_preview, content_full, reply_opening, miss_note, occurred_at)
    VALUES (?, ?, 'ben', ?, ?, ?, 'walrus prompt', 'walrus prompt', 'walrus reply', 'walrus note', ?)`,
    [id, session, surface === 'code' ? 'code_user_message' : 'cowork_user_message', surface, surface === 'chat' ? 'compliance' : 'otel', NOW - days * DAY]);
}

describe('a role with prompt text switched off', () => {
  it('is sent neither the reply nor the note about it', async () => {
    await prompt('live', 'cowork', 1);
    const { createAdminUser, createSession } = await import('@/lib/db/admin-queries');
    const { createRole, setAccountRole } = await import('@/lib/auth/roles');
    const lead = await createAdminUser({ email: 'lead@x.test', passwordHash: 'x', role: 'manager', department: 'Sales' });
    const open = async () => (await (await import('@/app/api/cowork/messages/route')).GET(get('/api/cowork/messages?sessionId=s-live', (await createSession({ userId: lead.id, expiresAt: NOW + 3600 })).token))).text();
    expect(await open()).toContain('walrus reply');
    await setAccountRole(lead.id, (await createRole({ name: 'No text', base: 'manager', off: ['prompts'] })).key);
    const body = await open();
    expect(body).toContain('text_withheld');
    expect(body).not.toContain('walrus');
  });
});

describe('reading and downloading prompts', () => {
  it('is on the record, with who did it', async () => {
    await sql.run("INSERT INTO pulse_classifications (cowork_message_id, user_id, tier, task_type, classifier_confidence, classifier_model, classifier_status, classified_at) VALUES ('live', 'ben', 1, 'unknown', 0, 'm', 'failed', ?)", [NOW]);
    const pc = await sql.get<{ id: number }>("SELECT id FROM pulse_classifications WHERE cowork_message_id = 'live'");
    const cycle = await sql.get<{ id: number }>("INSERT INTO pulse_audit_cycles (period, sample_seed, created_at) VALUES ('2026-01', 1, ?) RETURNING id", [NOW]);
    await sql.run("INSERT INTO pulse_audit_items (cycle_id, classification_id, stratum, model_tier) VALUES (?, ?, 'all', 1)", [cycle!.id, pc!.id]);
    expect((await (await import('@/app/api/admin/export/route')).GET(get('/api/admin/export', admin))).status).toBe(200);
    expect((await (await import('@/app/api/users/export/route')).GET(get('/api/users/export?id=ben', admin))).status).toBe(200);
    expect((await (await import('@/app/api/pulse/admin/health/route')).GET(get('/api/pulse/admin/health', admin))).status).toBe(200);
    expect((await (await import('@/app/api/pulse/admin/audit/route')).GET(get('/api/pulse/admin/audit', admin))).status).toBe(200);
    expect(h.logged.map(e => [e.resource, e.action, e.actorEmail])).toEqual([
      ['prompts', 'EXPORT', 'adm@x.test'], ['user-data', 'EXPORT', 'adm@x.test'], ['pulse/admin/health', 'READ', 'adm@x.test'],
      ['pulse/admin/audit', 'READ', 'adm@x.test'],
    ]);
  });
});

describe('clean-up', () => {
  it.each(['strip', 'purge'])('takes the prompt\u2019s words out of alerts, open ones too, and goes by each product\u2019s time limit (%s)', async (mode) => {
    const { setConfigValue } = await import('@/lib/config');
    await setConfigValue('retentionMode', mode);
    await setConfigValue('retentionChatDays', '30');
    await sql.run('DELETE FROM alerts');
    await sql.run('DELETE FROM cowork_session_descriptions');
    for (const [id, surface, days] of [['old', 'cowork', 120], ['new', 'cowork', 5], ['chat40', 'chat', 40], ['cow40', 'cowork', 40]] as const) {
      await prompt(`${mode}-${id}`, surface, days);
      await sql.run("INSERT INTO cowork_session_descriptions (session_id, user_id, description, attempts, occurred_at, generated_at) VALUES (?, 'ben', 'walrus summary', 1, ?, ?)", [`s-${mode}-${id}`, NOW - days * DAY, NOW - days * DAY]);
    }
    const alert = (id: string, type: string, evidence: object, days = 1) => sql.run("INSERT INTO alerts (id, user_id, alert_type, severity, title, explanation, status, generated_at, raw_evidence) VALUES (?, 'ben', ?, 'high', 'T', 'walrus says', 'open', ?, ?)", [id, type, NOW - days * DAY, JSON.stringify(evidence)]);
    const ai = { severity: 'high', reasoning: 'walrus', recommended_action: 'ask about walrus' };
    await alert('i-old', 'intent', { surface: 'cowork', message_id: `${mode}-old`, ai_assessment: ai });
    await alert('i-new', 'intent', { surface: 'cowork', message_id: `${mode}-new`, ai_assessment: ai });
    await alert('p-old', 'policy', { surface: 'cowork', message_id: `${mode}-old`, pii_type: 'nino', masked_value: 'QQ**', evidence: 'walrus' });
    // Raised yesterday by a late sync, about a prompt typed 40 days ago in Chat, kept 30.
    await alert('late', 'policy', { surface: 'chat', message_id: `${mode}-chat40`, pii_type: 'nino', evidence: 'walrus' });
    await sql.run("INSERT INTO cowork_session_descriptions (session_id, user_id, description, attempts, occurred_at, generated_at) VALUES (?, 'ben', 'walrus', 1, ?, ?)", [`s-${mode}-orphan`, NOW - 40 * DAY, NOW - 40 * DAY]);
    await alert('p-gone', 'policy', { surface: 'cowork', message_id: 'never-stored', pii_type: 'nino', evidence: 'walrus' }, 200);
    const { runRetentionCleanup, REASONING_REMOVED } = await import('@/lib/retention/cleanup');
    await runRetentionCleanup();
    const rows = Object.fromEntries((await sql.all<{ id: string; x: string; e: string }>('SELECT id, explanation AS x, raw_evidence::text AS e FROM alerts')).map(r => [r.id, r]));
    expect(rows['i-old'].x).toBe(REASONING_REMOVED);
    expect(rows['i-old'].e).not.toContain('walrus');
    expect(rows['late'].e).not.toContain('walrus');
    expect(rows['p-old'].e).not.toContain('walrus');
    expect(rows['p-old'].e).toContain('QQ**');
    expect(rows['p-gone'].e).not.toContain('walrus');
    expect(rows['i-new'].x).toBe('walrus says');
    expect(rows['i-new'].e).toContain('walrus');
    const left = (await sql.all<{ s: string }>('SELECT session_id AS s FROM cowork_session_descriptions ORDER BY 1')).map(r => r.s);
    expect(left).toEqual([`s-${mode}-cow40`, `s-${mode}-new`]);
  });
});

describe('secrets and personal data', () => {
  // Put together here, so no scanner takes a made-up key for a real one.
  const HEADER = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
  const body = 'MIIEfakefakefake\nZZZfakefakefake==';
  it.each(['RSA PRIVATE KEY', 'PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'PGP PRIVATE KEY BLOCK'])('hides the whole of a %s, and what follows stays', (kind) => {
    const text = `key:\n-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----\nthanks`;
    expect(detectPii(text)).toContain('private_key');
    expect(redactPii(text)).toBe('key:\n[private key detected]\nthanks');
    expect(JSON.stringify(detectPiiWithMatches(text))).not.toContain('MII');
  });
  it('keeps what follows a header that is only mentioned', () => {
    expect(redactPii(`What does ${HEADER} mean? Then write a forecast.`)).toBe('What does [private key detected] mean? Then write a forecast.');
    expect(redactPii(`"${HEADER}\\n${'A'.repeat(40)}`)).not.toContain('AAAA');
  });
  it.each(['> ', '12: ', '"', '+ '])('hides a cut key whose lines start %j', (lead) => {
    expect(redactPii(`${HEADER}\n${lead}${'A'.repeat(40)}\n${lead}${'B'.repeat(40)}`)).not.toMatch(/AAAA|BBBB/);
  });
  it('hides a key cut before its end, and reads a public key as nothing', () => {
    expect(redactPii(`${HEADER}\n${body}`)).toBe('[private key detected]');
    expect(detectPii(`-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`)).not.toContain('private_key');
  });
  it('takes no time over one very long word, and finds the same addresses', () => {
    const start = performance.now();
    detectPii('a'.repeat(60_000));
    detectPii(HEADER.repeat(2000));
    expect(performance.now() - start).toBeLessThan(1000);
    expect(redactPii('(ann.b+c@corp.example) or <x@y.test>')).not.toMatch(/ann\.b|x@y/);
    for (const join of ['%2C', '%3B', '-', '_', '+', '--', ',', ' ']) expect(redactPii(`to=john@acme.test${join}jane@acme.test`)).not.toContain('jane');
  });
});
