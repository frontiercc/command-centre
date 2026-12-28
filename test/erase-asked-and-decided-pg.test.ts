// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// What a leader asked and decided: gone with them when they are erased.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

let sql: TestSql, cleanup: () => Promise<void>;
beforeAll(async () => {
  ({ sql, cleanup } = await createTestDatabase());
  for (const id of ['ana', 'ben']) await sql.run("INSERT INTO users (id, email, display_name) VALUES (?, ?, ?)", [id, `${id}@x.test`, id]);
  for (const [id, by] of [['q1', 'Ana@x.test'], ['q2', 'ben@x.test']]) await sql.run("INSERT INTO ask_log (id, asked_at, asked_by, question, lookups_json, outcome, model) VALUES (?, 1, ?, 'Which team leads?', '[]', 'answered', 'm')", [id, by]);
  for (const [dept, by] of [['Risk', 'ana@x.test'], ['Sales', 'ben@x.test']]) await sql.run("INSERT INTO decision_log (card, department, recommended, chosen, headline, figures_json, decided_by, decided_at, look_again_at) VALUES ('hire', ?, 'yes', 'yes', 'h', '{}', ?, 1, 2)", [dept, by]);
}, 120_000);
afterAll(async () => cleanup?.());

it('takes their email off the decisions they made, and keeps the decision', async () => {
  const { deleteUserData } = await import('@/lib/db/queries/user-data');
  await deleteUserData('ana');
  expect(await sql.all('SELECT department, decided_by FROM decision_log ORDER BY department')).toEqual([{ department: 'Risk', decided_by: 'erased' }, { department: 'Sales', decided_by: 'ben@x.test' }]);
  expect(await sql.all('SELECT id FROM ask_log')).toEqual([{ id: 'q2' }]);
});
