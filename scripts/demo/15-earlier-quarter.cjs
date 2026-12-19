// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Sample data: the quarter before. The other sample scripts cover the last 13
// weeks, so every page that compares a quarter with the quarter before had
// nothing to compare with ("up from 0", "nothing recorded the quarter
// before"). This step copies the sample's own activity from the last 91 days
// back by 91 days: fewer sessions (six in ten) and shallower work (some
// frontier tasks become meaningful, some meaningful become administrative),
// so the organisation reads as growing into its use of AI.
//
// Copies Claude (Cowork, Claude in Office and Google, Claude Code, Claude
// Chat) and ChatGPT and Codex activity: prompts and events, their grades,
// sessions, Claude Code metrics, skill and connector use, and OpenAI's turns,
// actions, replies, session times and costs. Session figures, weekly history
// and the Hub's rolling figures are worked out afterwards from these rows, as
// for the rest of the sample. Alerts, new ways of working and use case
// matches are not copied: those belong to the current quarter.
//
// Every copied id carries 'ffq-' (after the type prefix where an id has one,
// such as 'codex:' or 'chatgpt:', which the Hub reads to tell the products
// apart), so a re-run removes the last copy first. Run by scripts/demo/load.cjs
// after every other activity step, before session figures and weekly history.
const { Client } = require('pg');

const DAY = 86400;
const SHIFT = 91 * DAY;
const MARK = 'ffq-';
// Share of sessions copied, out of 100, chosen by a hash of the session id so
// a session's prompts, events and figures are copied (or not) together.
const KEEP_PCT = 60;
// Share of copied tasks stepped down a tier, out of 100.
const FRONTIER_DOWN_PCT = 55;
const MEANINGFUL_DOWN_PCT = 45;
// People whose activity belongs to the Team Coaching and So What steps only.
const EXCLUDED_PEOPLE = ['ff-coach-%', 'ff-sw-%'];

// An id with a type prefix ('codex:abc') keeps it in front: 'codex:ffq-abc'.
const markId = (col) => `CASE WHEN ${col} IS NULL THEN NULL
  WHEN ${col} ~ '^[a-z-]+:' THEN regexp_replace(${col}, '^([a-z-]+):', '\\1:${MARK}')
  ELSE '${MARK}' || ${col} END`;
const isMarked = (col) => `(${col} LIKE '${MARK}%' OR ${col} ~ '^[a-z-]+:${MARK}')`;
const kept = (col) => `(abs(hashtext(${col})) % 100) < ${KEEP_PCT}`;
const notExcluded = (col) => EXCLUDED_PEOPLE.map((p) => `${col} NOT LIKE '${p}'`).join(' AND ');
const stepDown = (tierCol, keyCol) => `CASE
  WHEN ${tierCol} = 3 AND (abs(hashtext(${keyCol} || 't')) % 100) < ${FRONTIER_DOWN_PCT} THEN 2
  WHEN ${tierCol} = 2 AND (abs(hashtext(${keyCol} || 't')) % 100) < ${MEANINGFUL_DOWN_PCT} THEN 1
  ELSE ${tierCol} END`;

// Each table: its time column for choosing rows from the last 91 days, the
// column whose session decides whether a row is copied, the id columns to
// mark, the time columns to move back, and columns given a fixed value.
// Columns the database fills itself (identity columns) are left out.
const TABLES = [
  { table: 'cowork_messages', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id', 'prompt_id'], times: ['occurred_at', 'ingested_at'], omit: ['seq'],
    // Personal-data and intent flags belong to this quarter's alerts.
    set: { flagged: '0', flag_reason: 'NULL', pii_verdict_reason: 'NULL' } },
  { table: 'pulse_classifications', when: 'msg_occurred_at', session: 'msg_session_id',
    ids: ['cowork_message_id', 'msg_session_id'], times: ['classified_at', 'msg_occurred_at'], omit: ['id'],
    set: { tier: stepDown('tier', 'cowork_message_id'), frontier_push_candidate: '0', capability_creation_candidate: '0' } },
  { table: 'cowork_sessions', when: 'started_at', session: 'id',
    ids: ['id', 'conversation_id'], times: ['started_at', 'ended_at', 'created_at'] },
  { table: 'cowork_skill_invocations', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id', 'prompt_id'], times: ['occurred_at', 'ingested_at'], omit: ['seq'] },
  { table: 'cowork_mcp_invocations', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id', 'prompt_id'], times: ['occurred_at', 'ingested_at'], omit: ['seq'] },
  { table: 'code_session_stats', when: 'first_at', session: 'session_id',
    ids: ['session_id'], times: ['first_at', 'last_at', 'computed_at'] },
  { table: 'code_session_classifications', when: 'classified_at', session: 'session_id',
    ids: ['session_id'], times: ['classified_at'],
    // By-hand estimates are for the last 30 days only.
    set: { tier: stepDown('tier', 'session_id'), human_minutes_low: 'NULL', human_minutes_likely: 'NULL', human_minutes_high: 'NULL' } },
  { table: 'code_assistant_meta', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id', 'prompt_id'], times: ['occurred_at', 'ingested_at'] },
  { table: 'code_otel_metrics', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id'], times: ['occurred_at', 'ingested_at'] },
  { table: 'codex_turns', when: 'started_at', session: 'session_id',
    ids: ['id', 'session_id'], times: ['started_at', 'completed_at', 'ingested_at'] },
  { table: 'codex_actions', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id'], times: ['occurred_at', 'ingested_at'] },
  { table: 'openai_replies', when: 'occurred_at', session: 'session_id',
    ids: ['id', 'session_id'], times: ['occurred_at', 'ingested_at'] },
  { table: 'chatgpt_session_time', when: 'first_at', session: 'session_id',
    ids: ['session_id'], times: ['first_at', 'last_at', 'computed_at'] },
  // Hourly costs have no session: chosen by their own id.
  { table: 'openai_costs', when: 'hour_start', session: 'id',
    ids: ['id'], times: ['hour_start', 'ingested_at'] },
];

(async () => {
  const ssl = process.env.CCC_PG_SSL && process.env.CCC_PG_SSL !== 'disable' ? { rejectUnauthorized: false } : false;
  const c = new Client({ connectionString: process.env.DATABASE_URL, ssl });
  await c.connect();
  const now = Math.floor(Date.now() / 1000);
  const from = now - SHIFT;

  try {
    await c.query('BEGIN');

    // The last copy goes first, children before the rows they point at. Rows the Hub built from
    // the last copy (session figures, descriptions) point at it too: any row in another table
    // whose foreign key names a copied row goes before it.
    const refs = (await c.query(`
      SELECT src.relname AS child, a.attname AS col, tgt.relname AS parent
      FROM pg_constraint k
      JOIN pg_class src ON src.oid = k.conrelid
      JOIN pg_class tgt ON tgt.oid = k.confrelid
      JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
      WHERE k.contype = 'f' AND array_length(k.conkey, 1) = 1 AND tgt.relname = ANY($1)
        AND format_type(a.atttypid, a.atttypmod) = 'text'`,
    [TABLES.map((t) => t.table)])).rows;
    for (const t of [...TABLES].reverse()) {
      for (const r of refs.filter((x) => x.parent === t.table && !TABLES.some((y) => y.table === x.child))) {
        await c.query(`DELETE FROM ${r.child} WHERE ${isMarked(r.col)}`);
      }
      await c.query(`DELETE FROM ${t.table} WHERE ${isMarked(t.ids[0])}`);
    }

    // Claude Code sessions first: their grades point at them.
    const order = ['code_session_stats', ...TABLES.map((t) => t.table).filter((n) => n !== 'code_session_stats')];
    for (const name of order) {
      const t = TABLES.find((x) => x.table === name);
      const cols = (await c.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`, [t.table])).rows
        .map((r) => r.column_name).filter((n) => !(t.omit || []).includes(n));
      const userCol = cols.includes('user_id') ? 'user_id' : null;
      const exprs = cols.map((col) => {
        if (t.set && col in t.set) return t.set[col];
        if (t.ids.includes(col)) return markId(col);
        if (t.times.includes(col)) return `CASE WHEN ${col} IS NULL THEN NULL ELSE ${col} - ${SHIFT} END`;
        return col;
      });
      const where = [
        `${t.when} >= ${from}`,
        `${t.session} IS NOT NULL`,
        kept(t.session),
        `NOT ${isMarked(t.ids[0])}`,
        userCol ? `(user_id IS NULL OR (${notExcluded('user_id')}))` : 'TRUE',
      ].join(' AND ');
      // A grade is copied only with its message, a Claude Code grade only with its session.
      let extra = '';
      if (t.table === 'pulse_classifications') {
        extra = ` AND EXISTS (SELECT 1 FROM cowork_messages m WHERE m.id = ${markId('pulse_classifications.cowork_message_id')})`;
      }
      if (t.table === 'code_session_classifications') {
        extra = ` AND EXISTS (SELECT 1 FROM code_session_stats s WHERE s.session_id = ${markId('code_session_classifications.session_id')})`;
      }
      const r = await c.query(
        `INSERT INTO ${t.table} (${cols.join(', ')})
         SELECT ${exprs.join(', ')} FROM ${t.table} WHERE ${where}${extra}
         ON CONFLICT DO NOTHING`);
      console.log(`[earlier-quarter] ${t.table}: ${r.rowCount} rows.`);
    }

    // People were first seen when their earliest activity happened.
    await c.query(`UPDATE users u SET first_seen_at = m.first
      FROM (SELECT user_id, MIN(occurred_at) AS first FROM cowork_messages WHERE user_id IS NOT NULL GROUP BY user_id) m
      WHERE m.user_id = u.id AND (u.first_seen_at IS NULL OR u.first_seen_at > m.first)`);

    await c.query('COMMIT');
    console.log('[earlier-quarter] done.');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(e);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
})();
