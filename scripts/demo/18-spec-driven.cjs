// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Sample data: features built from a written spec, for the "start with a spec?" panels on
// Developer Pulse. Each feature below is given to one or two people of its department, and its
// steps are placed on their own Claude Code and Codex sessions from the last 30 days, oldest
// first, as the Hub records them (lib/pulse/code/spec-store.ts).
//
// Every row carries one of the feature names below, so a re-run (or --clean) replaces exactly
// these. Run by scripts/demo/load.cjs, once the coding sessions exist.
const { Client } = require('pg');

const STEPS = ['spec', 'plan', 'tasks', 'build'];
// department, approach, feature, how many people, how many steps it has reached
const FEATURES = [
  ['Engineering', 'spec-kit', '001-saved-searches', 2, 4],
  ['Engineering', 'spec-kit', '002-order-export', 1, 4],
  ['Engineering', 'spec-kit', '003-faster-checkout', 2, 3],
  ['Engineering', 'spec-kit', '004-retry-failed-payments', 1, 4],
  ['Engineering', 'openspec', 'add-audit-trail', 1, 4],
  ['Engineering', 'openspec', 'split-billing-service', 2, 3],
  ['Engineering', 'openspec', 'add-rate-limits', 1, 4],
  ['Product', 'kiro', 'customer-feedback-board', 1, 4],
  ['Product', 'kiro', 'release-notes-page', 1, 2],
  ['Product', 'spec-kit', '005-onboarding-checklist', 1, 1],
  ['Product', 'bmad', 'supplier-portal', 1, 3],
  ['Finance', 'openspec', 'automate-month-end-pack', 1, 4],
  ['Finance', 'spec-kit', '006-invoice-matching', 1, 2],
];
// Your own page: a feature for each admin account that has coding sessions.
const OWN = ['spec-kit', '007-customer-health-page', 3];

(async () => {
  const ssl = process.env.CCC_PG_SSL && process.env.CCC_PG_SSL !== 'disable' ? { rejectUnauthorized: false } : false;
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl });
  await c.connect();
  try {
    await c.query('BEGIN');
    await c.query('DELETE FROM code_spec_steps WHERE feature = ANY($1::text[])', [[...FEATURES.map((f) => f[2]), OWN[1]]]);
    let rows = 0;
    // Spread over the month; a person with few sessions does several steps in one.
    const place = async (mine, approach, feature, reached, offset) => {
      for (let i = 0; i < reached; i++) {
        const s = mine[Math.min(mine.length - 1, Math.floor(((i + offset) * mine.length) / 4))];
        const done = await c.query(`
          INSERT INTO code_spec_steps (user_id, session_id, product, approach, step, feature, first_at, last_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT DO NOTHING`, [s.user_id, s.session_id, s.product, approach, STEPS[i], feature, Number(s.at) + 300 * (i + 1)]);
        rows += done.rowCount;
      }
    };
    if (!process.argv.includes('--clean')) {
      const { rows: sessions } = await c.query(`
        SELECT COALESCE(au.role = 'admin', false) AS admin, COALESCE(NULLIF(TRIM(au.department), ''), NULLIF(TRIM(u.department), '')) AS dept, m.user_id, m.session_id,
               MAX(CASE WHEN m.source = 'codex' THEN 'openai' ELSE 'claude' END) AS product, MIN(m.occurred_at)::bigint AS at
          FROM cowork_messages m
          JOIN users u ON u.id = m.user_id
          LEFT JOIN admin_users au ON au.linked_cowork_user_id = m.user_id
         WHERE m.surface = 'code' AND m.message_type = 'code_user_message' AND m.session_id IS NOT NULL
           AND m.occurred_at >= extract(epoch FROM now())::bigint - 29 * 86400
         GROUP BY 1, 2, 3, 4 ORDER BY at, m.session_id`);
      const people = new Map(); // department -> person -> their sessions, oldest first
      for (const s of sessions) {
        if (!people.has(s.dept)) people.set(s.dept, new Map());
        const d = people.get(s.dept);
        d.set(s.user_id, [...(d.get(s.user_id) ?? []), s]);
      }
      const next = new Map();
      for (const [dept, approach, feature, count, reached] of FEATURES) {
        // The people with most sessions first, each feature going to the next in line.
        const team = [...(people.get(dept) ?? new Map()).values()].sort((a, b) => b.length - a.length || (a[0].user_id < b[0].user_id ? -1 : 1));
        if (team.length === 0) continue;
        for (let p = 0; p < Math.min(count, team.length); p++) {
          const turn = next.get(dept) ?? 0;
          next.set(dept, turn + 1);
          // One tool for the whole feature: two features in three in Claude Code, where the person uses it.
          const all = team[turn % team.length];
          const tool = all.filter((s) => s.product === (turn % 3 === 1 ? 'openai' : 'claude'));
          const mine = tool.length > 0 ? tool : all;
          await place(mine, approach, feature, reached, (turn % 3) / 3);
        }
      }
      const admins = new Map();
      for (const s of sessions) if (s.admin) admins.set(s.user_id, [...(admins.get(s.user_id) ?? []), s]);
      for (const mine of admins.values()) await place(mine, OWN[0], OWN[1], OWN[2], 0);
    }
    await c.query('COMMIT');
    console.log(`[spec-driven] ${rows} steps on ${FEATURES.length + 1} features.`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(e);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
