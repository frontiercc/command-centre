// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The erasure alert keeps the erased person's identifier as evidence and never
// their name or email: an alert that named them would outlive the erasure. Who
// was erased, and by whom, is in the access audit log (docs/security-and-data-protection.md).
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';
import { deleteUserData } from '@/lib/db/queries';

let sql: TestSql;
let cleanup: () => Promise<void>;

beforeAll(async () => {
  const testDb = await createTestDatabase();
  sql = testDb.sql;
  cleanup = testDb.cleanup;
});

afterAll(async () => cleanup?.());

beforeEach(async () => {
  await sql.run(`DELETE FROM alerts`);
  await sql.run(`DELETE FROM users`);
});

async function seedUser(id: string, email: string, displayName: string | null) {
  const now = Math.floor(Date.now() / 1000);
  await sql.run(
    `INSERT INTO users (id, email, display_name, source, first_seen_at, last_seen_at)
     VALUES (?, ?, ?, 'otel', ?, ?)`,
    [id, email, displayName, now, now],
  );
}

async function erasureAlertText(): Promise<string> {
  const row = await sql.get<{ explanation: string }>(
    `SELECT explanation FROM alerts WHERE title = 'User data erased (GDPR)' LIMIT 1`,
  );
  return row?.explanation ?? '';
}

describe('GDPR erasure alert', () => {
  it.each([['Ada Lovelace'], [null]])('records the identifier, never the name or email (display name %s)', async (name) => {
    await seedUser('user-uuid-1', 'ada@test.local', name);

    await deleteUserData('user-uuid-1');

    const text = await erasureAlertText();
    expect(text).toMatch(/^All data for user user-uuid-1 permanently deleted by admin on /);
    expect(text).not.toContain('Ada');
    expect(text).not.toContain('ada@');
  });
});
