// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Sample people's accounts (scripts/demo/sample-account.cjs) carry the
// person's own address, repair the made-up one earlier versions wrote, and
// never take over a login that already uses it.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'node:module';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

const require_ = createRequire(import.meta.url);
type Account = { id: string; email: string | null; displayName: string; department: string; replaceDepartment?: boolean };
const { linkSampleAccount } = require_('../scripts/demo/sample-account.cjs') as {
  linkSampleAccount: (db: import('pg').Pool, a: Account) => Promise<boolean>;
};

let sql: TestSql;
let pool: import('pg').Pool;
let cleanup: () => Promise<void>;
const anna: Account = { id: 'p1', email: 'anna.whitfield@acmecorp.example', displayName: 'Anna Whitfield', department: 'Finance' };
const accounts = () => sql.all(`SELECT id, email, department, linked_cowork_user_id AS linked, password_hash AS hash FROM admin_users ORDER BY id`);

beforeAll(async () => {
  const t = await createTestDatabase();
  sql = t.sql; cleanup = t.cleanup;
  pool = (t.client as unknown as { $client: import('pg').Pool }).$client;
});
afterAll(async () => cleanup());
beforeEach(async () => {
  await sql.run(`DELETE FROM admin_users`);
  await sql.run(`DELETE FROM users`);
  await sql.run(`INSERT INTO users (id, email, display_name, department) VALUES ('p1', ?, 'Anna Whitfield', 'Finance')`, [anna.email]);
});

describe('linkSampleAccount', () => {
  it('adds an account with the person\'s own address, once', async () => {
    expect(await linkSampleAccount(pool, anna)).toBe(true);
    expect(await linkSampleAccount(pool, anna)).toBe(false);
    expect(await accounts()).toEqual([{ id: 'p1', email: anna.email, department: 'Finance', linked: 'p1', hash: '__otel_pending__' }]);
  });

  it('replaces a made-up address from earlier sample data', async () => {
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, role, linked_cowork_user_id) VALUES ('p1', 'p1@ff-pending.invalid', '__otel_pending__', 'pulse', 'p1')`);
    await linkSampleAccount(pool, anna);
    expect(await accounts()).toEqual([{ id: 'p1', email: anna.email, department: 'Finance', linked: 'p1', hash: '__otel_pending__' }]);
  });

  it('leaves a login that already uses the address as it is', async () => {
    await sql.run(`INSERT INTO admin_users (id, email, password_hash, role) VALUES ('me', 'Anna.Whitfield@acmecorp.example', 'a-real-hash', 'admin')`);
    expect(await linkSampleAccount(pool, anna)).toBe(false);
    expect(await accounts()).toEqual([{ id: 'me', email: 'Anna.Whitfield@acmecorp.example', department: null, linked: null, hash: 'a-real-hash' }]);
  });

  it('gives no account to a person without an address', async () => {
    expect(await linkSampleAccount(pool, { ...anna, email: null })).toBe(false);
    expect(await accounts()).toEqual([]);
  });

  it('keeps a department unless told to replace it', async () => {
    await linkSampleAccount(pool, anna);
    await linkSampleAccount(pool, { ...anna, department: 'Legal' });
    expect((await accounts())[0]).toMatchObject({ department: 'Finance' });
    await linkSampleAccount(pool, { ...anna, department: 'Legal', replaceDepartment: true });
    expect((await accounts())[0]).toMatchObject({ department: 'Legal' });
  });
});
