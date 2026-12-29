// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Developer Pulse Team Coaching counts everyone who started recently, and lists the newest five.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { createTestDatabase } from './helpers/db';
import { getCoachingFigures } from '@/lib/pulse/code/coaching-figures';

let cleanup: () => Promise<void>;
const NOW = Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const { sql, cleanup: done } = await createTestDatabase();
  cleanup = done;
  for (let i = 0; i < 8; i++) {
    const at = NOW - (i + 1) * 86400;
    await sql.run("INSERT INTO users (id, email, department) VALUES (?, ?, 'Engineering')", [`s${i}`, `s${i}@test.local`]);
    await sql.run('INSERT INTO code_session_stats (session_id, user_id, first_at, last_at, computed_at) VALUES (?, ?, ?, ?, ?)', [`x${i}`, `s${i}`, at, at, NOW]);
    await sql.run("INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, status, classified_at) VALUES (?, ?, 'feature', 1, 0.9, 't', 'classified', ?)", [`x${i}`, `s${i}`, NOW]);
  }
}, 200_000);
afterAll(async () => cleanup());

it('counts all eight and names five', async () => {
  const team = (await getCoachingFigures('claude')).teams.find(t => t.department === 'Engineering')!;
  expect(team.newStarterCount).toBe(8);
  expect(team.newStarters).toHaveLength(5);
});
