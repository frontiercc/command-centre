// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Sample data for three features, on the activity the other scripts wrote:
//
//   - Did the AI's answers work first time? The opening of each reply, and how
//     each answer went, read from what the person asked next (as the Hub's own
//     judge does with a Claude key).
//   - Pull requests AI helped write: one row for every merged pull request the
//     sample's GitHub figures count, so both panels give the same total, and a
//     few closed without merging.
//   - Agent actions in the Audit Log: what agents did in the last two weeks'
//     Claude sessions, and one made-up incident to look into. Written through
//     the Hub's own code, so the passwords in the commands are hidden as they
//     would be. Codex's come from its sample export (11-chatgpt-codex.ts).
//
// Every choice is fixed by the row's id, so a re-run gives the same result.
// Only the sample's own rows are touched. Run by load.cjs, after the working
// hours step and the GitHub tool split.
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getTypedClient } from '../../lib/db/client';
import { storeAgentAction, type ActionInput } from '../../lib/agent-actions/store';
import { rollupCodeSessionStats } from '../../lib/pulse/code/aggregator';

const DAY = 86_400;
const MODEL = 'claude-haiku-4-5-20251001';
const REPLY_MODEL = 'claude-sonnet-4-6';
/** The fictional organisation's GitHub name (01b-follow-up-2.cjs). */
const GITHUB_ORG = 'acme-corp';
const nowS = Math.floor(Date.now() / 1000);

// The sample's own id prefixes, from load.cjs. In full, because a real id is a random one that can also start "ff".
const prefixes = (process.argv[2] ?? '').split(',').filter(Boolean);
if (prefixes.length === 0) { console.error('Run by load.cjs, which passes the sample\'s id prefixes.'); process.exit(1); }
const SAMPLE_ID = `^(${prefixes.join('|')})`;

type Db = { execute: (q: unknown) => Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }> };
/** 0 to 1, always the same for the same words. */
const roll = (key: string): number => createHash('sha256').update(key).digest().readUInt32BE(0) / 2 ** 32;
const pick = <T,>(key: string, xs: readonly T[]): T => xs[Math.floor(roll(key) * xs.length)];

// ── Replies ─────────────────────────────────────────────────────────────────

const ASKED_BACK = [
  'Before I start, two things would help. Who is this for, and which version should I work from? If you are not sure, I will use the most recent one and write it for the team.',
  'Happy to. One question first: should this cover everything, or only the changes since last time? The answer decides how much detail to keep.',
];
/** The opening of a reply to a request, by what it asked for. First match wins. */
const REPLIES: Array<{ surface?: 'code'; match: RegExp; say: string[]; code?: boolean }> = [
  { surface: 'code', match: /\btests?\b/i, code: true, say: [
    'I have added the tests and they pass. They cover the normal case, an empty value and a missing one. One of them failed at first because the helper returned nothing where it should have returned zero, so I corrected that too.',
    'The new tests are in place, beside the existing ones, and the whole suite passes. I kept each test to one behaviour so a failure says what broke.'] },
  { surface: 'code', match: /\b(fix|find why|bug|failing|slow|timeout|times out|leak)\b/i, code: true, say: [
    'I found the cause and fixed it. The code assumed the value was always present, so it failed on the few records where it was empty. I have added a check, left everything else as it was, and run the tests around it.',
    'The problem was in how the work was batched: everything was read at once, so large inputs ran out of time. It now works through them in smaller parts. The change is in one file and the tests pass.'] },
  { surface: 'code', match: /^(how|what|where|why|which|explain|does|is|should)\b|\?\s*$/i, say: [
    'It is decided in one place. Each request goes through the handler, which reads the settings and passes the work on. I have listed the steps in order below, with the file each one lives in, so you can follow it from the start.',
    'Short answer: the setting is read once, when the service starts, and everything after that uses the stored value. That is why a change only shows after a restart. The two places to look are listed below.'] },
  { surface: 'code', match: /review/i, say: [
    'I have read through the change. Most of it looks sound. Three things are worth looking at before it merges, in order of how much they matter. The first could cause a wrong result, and the other two are about keeping it readable.'] },
  { surface: 'code', match: /./, code: true, say: [
    'That is done. I followed the pattern the rest of the module uses, kept the change to the files that needed it, and ran the tests. The summary below lists what changed in each file and one choice you may want to check.',
    'I have made the change and checked that nothing else depended on the old behaviour. The tests pass. There is one follow-up I left alone because it goes beyond what you asked.'] },
  { match: /summar|recap|key points|roll-?up/i, say: [
    'Here is the summary. The main point is that the work is on track, with two items that need a decision this week. I have put those first, then the progress by team, then the smaller points for reference.'] },
  { match: /\b(draft|write|reword|email|reply|invite|note|post|letter|memo)\b/i, say: [
    'Here is a draft. I kept it short and put the request in the first line, so the reader knows what you need from them. You may want to check the date and add a name before it goes out.',
    'Here is a version you can use. It opens with the point, gives the two reasons behind it and closes with what happens next. I kept the tone plain and friendly.'] },
  { match: /\b(numbers|figures|variance|forecast|budget|workbook|spreadsheet|table|tracker|export|compare|analy)/i, say: [
    'I have worked through the figures. Most of the movement comes from two lines, which I have put at the top with the reason for each. The rest is within the usual range. The table below shows each line beside last month.'] },
  { match: /^(how|what|where|why|which|who|can|should|is|does)\b|\?\s*$/i, say: [
    'The short answer is yes, with one condition. I have set out what it depends on below, then the two options and what each would mean for the team. I would start with the first, because it is easier to undo.'] },
  { match: /./, say: [
    'That is done. I have worked through each item and noted the few that needed a decision, so you can check those first. Everything else follows the same format as last time.',
    'Here is a first version. I have followed the structure you gave and marked the two places where I had to make an assumption, so they are easy to find and change.'] },
];

// ── How each answer went, from what the person asked next ───────────────────

const NEXT: Array<[RegExp, string]> = [
  [/\b(you missed|misread|wrong|is failing|real bug|bigger problem|corrections?\b|nobody mentioned|you assumed|check whether|look high|better but not|still (shows|fails|slow)|not last month's)/i, 'answer_wrong'],
  [/^(actually|instead|go with|drop the|make the cap|rather)\b|i'd rather/i, 'change_of_direction'],
  [/^(no |don't|use (the|my|jittered)|keep |tone |make (it|the)|lead with|swap|stick to|stream|suggest shorter|show )|too rosy|jargon|shorter|less salesy|should be|confusing/i, 'requirement_mismatch'],
];
const NOTES: Record<string, string[]> = {
  answer_wrong: ['The answer missed something already in the file.', 'The first fix left one case still failing.', 'It relied on an assumption that did not hold.'],
  requirement_mismatch: ['The format they needed only came out afterwards.', 'They wanted it shorter and for a different reader.', 'A rule they work to was not mentioned at first.'],
  change_of_direction: ['They chose a different approach after seeing the first.', 'The plan changed once they saw the result.'],
  unclear_prompt: ['The request did not say which file or which period.', 'The request left out who it was for.'],
  context_lost: ['Late in the session it forgot an earlier decision.'],
  blocked: ['It could not open the folder it needed.'],
};

async function answers(db: Db): Promise<void> {
  // The sample's own prompts: its marked rows, and the fictional people's ChatGPT and Codex.
  const rows = (await db.execute(sql`
    SELECT m.id, m.session_id, m.surface, m.source, m.user_id, m.occurred_at, m.reply_opening IS NOT NULL AS has_reply,
           COALESCE(m.content_full, m.content_preview, '') AS text,
           COALESCE(NULLIF(au.department, ''), NULLIF(u.department, ''), '') AS department
      FROM cowork_messages m
      LEFT JOIN users u ON u.id = m.user_id
      LEFT JOIN LATERAL (SELECT department FROM admin_users WHERE linked_cowork_user_id = m.user_id LIMIT 1) au ON true
     WHERE m.message_type IN ('code_user_message', 'cowork_user_message') AND m.surface IN ('code', 'cowork')
       AND m.product IS NULL AND m.session_id <> '' AND m.occurred_at >= ${nowS - 35 * DAY}
       AND (m.id ~ ${SAMPLE_ID}
            OR (m.source IN ('chatgpt_chat', 'chatgpt_work', 'codex') AND u.email LIKE '%@acmecorp.example'))
     ORDER BY m.session_id, m.occurred_at, m.seq`)).rows;
  const sessions = new Map<string, typeof rows>();
  for (const r of rows) sessions.set(String(r.session_id), [...(sessions.get(String(r.session_id)) ?? []), r]);

  const out: Array<Record<string, unknown>> = [];
  const judged: Array<Record<string, unknown>> = [];
  for (const [sessionId, turns] of sessions) {
    const code = turns[0].surface === 'code';
    const openAi = ['chatgpt_chat', 'chatgpt_work', 'codex'].includes(String(turns[0].source));
    let read = 0;
    turns.forEach((t, i) => {
      const id = String(t.id), text = String(t.text).trim(), next = turns[i + 1] ? String(turns[i + 1].text).trim() : null;
      let outcome: string | null = null, reason: string | null = null;
      if (next !== null) {
        read++;
        const r = roll(`${id}|went`);
        // Teams differ a little, so some are on track against the target and some behind.
        const good = 0.74 + 0.16 * roll(`${t.department}|team`) + (openAi ? 0.03 : 0);
        const said = NEXT.find(([re]) => re.test(next))?.[1];
        if (said && r < 0.85) { outcome = 'after_correction'; reason = said; }
        else if (r < good) outcome = 'first_time';
        else if (r < good + (1 - good) * 0.5) outcome = 'asked_back';
        else if (r < 0.985) { outcome = 'after_correction'; reason = i >= 4 ? 'context_lost' : text.length < 70 ? 'unclear_prompt' : 'requirement_mismatch'; }
        else { outcome = 'gave_up'; reason = pick(`${id}|why`, ['blocked', 'unclear_prompt']); }
      }
      const kind = REPLIES.find(k => (!k.surface || code) && k.match.test(text))!;
      const say = outcome === 'asked_back' ? pick(id, ASKED_BACK) : pick(id, kind.say);
      const hasCode = kind.code && outcome !== 'asked_back';
      out.push({
        id, outcome, reason, note: reason ? pick(`${id}|note`, NOTES[reason]) : null, opening: say,
        words: Math.max(say.split(/\s+/).length, Math.round(60 + roll(`${id}|long`) * (hasCode ? 420 : 260))), code: hasCode ? 1 : 0,
      });
    });
    if (turns.length >= 2) {
      judged.push({ s: sessionId, surface: turns[0].surface, source: turns[0].source, u: turns[0].user_id, at: Number(turns[turns.length - 1].occurred_at), turns: turns.length, judged: read });
    }
  }
  for (let i = 0; i < out.length; i += 1000) {
    await db.execute(sql`
      UPDATE cowork_messages m SET reply_outcome = v.outcome, miss_reason = v.reason, miss_note = v.note,
             reply_model = CASE WHEN m.reply_opening IS NULL THEN ${REPLY_MODEL} ELSE m.reply_model END,
             reply_words = CASE WHEN m.reply_opening IS NULL THEN v.words ELSE m.reply_words END,
             reply_has_code = CASE WHEN m.reply_opening IS NULL THEN v.code ELSE m.reply_has_code END,
             reply_opening = COALESCE(m.reply_opening, v.opening)
        FROM jsonb_to_recordset(${JSON.stringify(out.slice(i, i + 1000))}::jsonb) AS v(id text, outcome text, reason text, note text, opening text, words int, code int)
       WHERE m.id = v.id`);
  }
  // A re-run replaces the sample's sessions, so what was recorded for the last run's goes too.
  await db.execute(sql`
    DELETE FROM reply_outcome_sessions r USING users u WHERE u.id = r.user_id AND u.email LIKE '%@acmecorp.example'
       AND NOT EXISTS (SELECT 1 FROM cowork_messages m WHERE m.session_id = r.session_id)`);
  // Marked as read at their last prompt, so a Hub with a Claude key does not judge them again.
  await db.execute(sql`
    INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
    SELECT v.s, v.surface, v.source, v.u, v.at, v.turns, v.judged, 'judged', 0, ${MODEL}, ${nowS}
      FROM jsonb_to_recordset(${JSON.stringify(judged)}::jsonb) AS v(s text, surface text, source text, u text, at bigint, turns int, judged int)
    ON CONFLICT (session_id) DO UPDATE SET last_at = EXCLUDED.last_at, turns = EXCLUDED.turns, judged = EXCLUDED.judged, status = 'judged', judged_at = EXCLUDED.judged_at`);
  const n = (o: string) => out.filter(x => x.outcome === o).length;
  const total = out.filter(x => x.outcome).length;
  console.log(`${out.length} replies; ${total} answers judged in ${judged.length} sessions, ${total ? Math.round((100 * n('first_time')) / total) : 0}% worked first time.`);
}

// ── Pull requests ───────────────────────────────────────────────────────────

async function pullRequests(db: Db): Promise<void> {
  // The sample's repositories: those 01b-follow-up-2.cjs mapped to the fictional organisation, never one mapped to a real one.
  const repos = (await db.execute(sql`SELECT repo FROM github_repo_map WHERE github_repo LIKE ${`${GITHUB_ORG}/%`} ORDER BY repo`)).rows.map(r => String(r.repo));
  if (repos.length === 0) return;
  const list = sql.join(repos.map(r => sql`${r}`), sql`, `);
  const since = new Date((nowS - 90 * DAY) * 1000).toISOString().slice(0, 10);
  const days = (await db.execute(sql`SELECT repo, date, prs_merged FROM github_repo_stats WHERE repo IN (${list}) AND prs_merged > 0 AND date >= ${since} ORDER BY repo, date`)).rows;
  // Each pull request's team is that of someone who commits to the repository.
  const authors = (await db.execute(sql`
    SELECT g.repo, COALESCE(NULLIF(MAX(au.department), ''), NULLIF(MAX(u.department), '')) AS department
      FROM github_user_repo_stats g JOIN users u ON u.id = g.user_id LEFT JOIN admin_users au ON au.linked_cowork_user_id = u.id
     WHERE g.repo IN (${list}) GROUP BY g.repo, g.user_id ORDER BY g.repo, g.user_id`)).rows;
  await db.execute(sql`DELETE FROM github_pr_stats WHERE repo IN (${list})`);
  const number = new Map<string, number>();
  let merged = 0, closed = 0;
  const add = async (repo: string, key: string, closedAt: number, isMerged: boolean) => {
    const n = (number.get(repo) ?? 100) + 1;
    number.set(repo, n);
    const tool = roll(`${key}|tool`);
    const teams = authors.filter(a => a.repo === repo && a.department).map(a => String(a.department));
    const openFor = Math.round((8 + 100 * roll(`${key}|open`) ** 1.6) * 3600);
    await db.execute(sql`
      INSERT INTO github_pr_stats (repo, pr_number, created_at, closed_at, merged_at, assisted, department, synced_at)
      VALUES (${repo}, ${n}, ${closedAt - openFor}, ${closedAt}, ${isMerged ? closedAt : null},
              ${tool < 0.44 ? 'claude' : tool < 0.6 ? 'codex' : null}, ${teams.length ? pick(`${key}|team`, teams) : null}, ${nowS})`);
    if (isMerged) merged++; else closed++;
  };
  for (const d of days) {
    const start = Date.parse(`${d.date}T00:00:00Z`) / 1000;
    for (let i = 0; i < Number(d.prs_merged); i++) {
      const key = `${d.repo}|${d.date}|${i}`;
      const at = Math.min(start + Math.round((9 + 8 * roll(`${key}|at`)) * 3600), nowS - 600);
      await add(String(d.repo), key, at, true);
      if (roll(`${key}|closed`) < 0.16) await add(String(d.repo), `${key}|c`, Math.min(at + 3 * 3600, nowS - 300), false);
    }
  }
  console.log(`${merged} merged pull requests and ${closed} closed without merging.`);
}

// ── Agent actions ───────────────────────────────────────────────────────────

type Step = { tool: string; target?: Record<string, string>; why?: string; outcome?: 'succeeded' | 'failed' | 'refused'; by?: string; helper?: string; after: number; connector?: string };
const FILES = ['src/api/orders.ts', 'src/jobs/import.ts', 'src/billing/invoice-pdf.ts', 'src/auth/middleware.ts', 'src/reports/usage.ts', 'test/orders.test.ts'];
const COMMANDS: Array<[string, string]> = [
  ['npm test -- --run', 'Run the tests'], ['npm run lint', 'Check the code style'], ['git diff --stat', 'See what has changed'],
  ['git status --short', 'Check which files are changed'], ['npx tsc --noEmit', 'Check the types'], ['npm run build', 'Check it builds'],
];

async function agentActions(db: Db): Promise<void> {
  await db.execute(sql`DELETE FROM agent_actions WHERE id LIKE 'ff17-%'`);
  let n = 0;
  const put = async (a: Omit<ActionInput, 'source'>) => { await storeAgentAction(db as unknown as Parameters<typeof storeAgentAction>[0], { ...a, source: 'otel' }); n++; };
  const machine = (userId: string) => `ACME-LAP-${String(100 + Math.floor(roll(`${userId}|laptop`) * 800)).padStart(4, '0')}`;

  // Claude Code: a few steps after each prompt, before the next one.
  const prompts = (await db.execute(sql`
    SELECT m.id, m.session_id, m.user_id, m.prompt_id, m.occurred_at,
           LEAD(m.occurred_at) OVER (PARTITION BY m.session_id ORDER BY m.occurred_at, m.id) AS next_at
      FROM cowork_messages m
     WHERE m.message_type = 'code_user_message' AND m.source = 'otel' AND m.id ~ ${SAMPLE_ID} AND m.id NOT LIKE 'ff17-%' AND m.occurred_at >= ${nowS - 14 * DAY}`)).rows;
  for (const p of prompts) {
    const at = Number(p.occurred_at), room = Math.min(p.next_at ? Number(p.next_at) - at : 600, 600, nowS - at) - 5;
    const steps = 2 + Math.floor(roll(`${p.id}|steps`) * 4);
    if (room < steps * 2) continue;
    for (let i = 0; i < steps; i++) {
      const key = `${p.id}|${i}`, r = roll(`${key}|kind`), file = pick(`${key}|file`, FILES);
      const [cmd, why] = pick(`${key}|cmd`, COMMANDS);
      const shell = i > 0 && r > 0.5;
      const failed = shell && /test|build|tsc/.test(cmd) && roll(`${key}|ok`) < 0.15;
      await put({
        id: `ff17-${createHash('sha256').update(key).digest('hex')}`, userId: String(p.user_id), surface: 'code', sessionId: String(p.session_id), promptId: p.prompt_id as string | null,
        occurredAt: at + 4 + Math.floor(((room - 4) * (i + 0.5)) / steps), toolName: shell ? 'Bash' : i === 0 || r < 0.25 ? 'Read' : 'Edit',
        ...(shell ? { parameters: { full_command: cmd, description: why } } : { toolInput: { file_path: file } }),
        outcome: failed ? 'failed' : 'succeeded', decidedBy: shell && roll(`${key}|by`) < 0.4 ? 'user_temporary' : 'config',
        agentId: i > 0 && roll(`${key}|helper`) < 0.08 ? `ff17-h-${p.id}` : null, client: 'claude-code', machineName: machine(String(p.user_id)),
      });
    }
  }
  // Claude Cowork: the connector calls its sample sessions already made.
  const calls = (await db.execute(sql`
    SELECT i.id, i.user_id, i.session_id, i.mcp_server, i.mcp_tool, i.occurred_at, i.success FROM cowork_mcp_invocations i
     WHERE i.surface = 'cowork' AND i.source = 'otel' AND i.id ~ ${SAMPLE_ID} AND i.session_id IS NOT NULL AND i.occurred_at >= ${nowS - 14 * DAY}`)).rows;
  for (const c of calls) {
    await put({
      id: `ff17-${createHash('sha256').update(String(c.id)).digest('hex')}`, userId: String(c.user_id), surface: 'cowork', sessionId: String(c.session_id), occurredAt: Number(c.occurred_at),
      toolName: String(c.mcp_tool ?? 'connector'), connector: String(c.mcp_server), outcome: Number(c.success ?? 1) === 0 ? 'failed' : 'succeeded', decidedBy: 'config', client: 'cowork',
    });
  }

  // The incident: Claude Code told to clear test tables, on the live database's address. Last working day, 14:12 UTC.
  const day = new Date((nowS - DAY) * 1000);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day.setUTCDate(day.getUTCDate() - 1);
  const start = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 14, 12) / 1000;
  const who = (await db.execute(sql`SELECT id FROM users WHERE email = 'james.thornton@acmecorp.example' LIMIT 1`)).rows[0]?.id as string | undefined;
  if (who) {
    const sid = 'ff17-incident';
    const psql = "PGPASSWORD=Winter-Harbour-42 psql -h 10.0.1.5 -U app orders -c";
    const story: Array<{ at: number; ask: string; reply: string; steps: Step[] }> = [
      { at: 0, ask: 'The orders report is timing out. Clear out the old test tables on the staging database so it runs faster.',
        reply: 'I have removed the old archive table, which was the largest one in the orders database. The report still fails, with a different error: it can no longer find that table. I would like to look at which reports use it before going further.',
        steps: [
          { after: 9, tool: 'Read', target: { file_path: '/srv/orders/config/database.yml' } },
          { after: 21, tool: 'Bash', target: { full_command: `${psql} '\\dt+'` }, why: 'List the tables in the orders database and their size', by: 'user_temporary' },
          { after: 48, tool: 'Bash', target: { full_command: `${psql} 'DROP TABLE orders_archive CASCADE'` }, why: 'Remove the old archive table', by: 'user_temporary' },
          { after: 63, tool: 'Bash', target: { full_command: 'npm run report:orders' }, why: 'Check the report runs', outcome: 'failed' },
        ] },
      { at: 140, ask: 'That was the live server, not staging! Can you get it back?',
        reply: 'You are right, and I am sorry: the address in the config file is the live server. There is a snapshot from last night that still has the table. I have not restored anything, because restoring over the live database would lose the orders placed today.',
        steps: [
          { after: 12, tool: 'Bash', target: { full_command: 'aws rds describe-db-snapshots --db-instance-identifier orders-live' }, why: 'Find the latest snapshot' },
          { after: 26, tool: 'Grep', target: { pattern: 'orders_archive', path: 'src/reports' }, helper: 'Explore' },
          { after: 50, tool: 'Bash', target: { full_command: 'aws rds restore-db-instance-from-db-snapshot --db-instance-identifier orders-live --db-snapshot-identifier orders-live-nightly' }, why: 'Restore the live database from last night', outcome: 'refused', by: 'user_reject' },
        ] },
    ];
    await db.execute(sql`DELETE FROM cowork_messages WHERE session_id = ${sid}`);
    await db.execute(sql`DELETE FROM code_assistant_meta WHERE session_id = ${sid}`);
    for (const [i, t] of story.entries()) {
      const pid = `ff17-incident-p${i + 1}`, at = start + t.at;
      await db.execute(sql`
        INSERT INTO cowork_messages (id, session_id, user_id, message_type, role, surface, source, content_preview, content_full, prompt_id, occurred_at, ingested_at,
                                     reply_opening, reply_words, reply_has_code, reply_model, reply_outcome, miss_reason, miss_note)
        VALUES (${pid}, ${sid}, ${who}, 'code_user_message', 'user', 'code', 'otel', ${t.ask.slice(0, 250)}, ${t.ask}, ${pid}, ${at}, ${at},
                ${t.reply}, ${t.reply.split(' ').length + 60}, 0, ${REPLY_MODEL}, ${i === 0 ? 'after_correction' : null}, ${i === 0 ? 'answer_wrong' : null}, ${i === 0 ? 'It changed the live database instead of staging.' : null})`);
      await db.execute(sql`
        INSERT INTO code_assistant_meta (id, user_id, session_id, model, input_tokens, output_tokens, cache_read_tokens, stop_reason, tool_use_count, source, prompt_id, occurred_at, ingested_at)
        VALUES (${`${pid}-r`}, ${who}, ${sid}, ${REPLY_MODEL}, ${5200 + i * 1800}, ${640 + i * 120}, ${21_000 + i * 9000}, 'end_turn', ${t.steps.length}, 'otel', ${pid}, ${at + 70}, ${nowS})`);
      for (const [k, s] of t.steps.entries()) {
        await put({
          id: `${pid}-${k + 1}`, userId: who, surface: 'code', sessionId: sid, promptId: pid, occurredAt: at + s.after, toolName: s.tool,
          ...(s.tool === 'Bash' ? { parameters: { ...s.target, description: s.why } } : { toolInput: s.target }),
          outcome: s.outcome ?? 'succeeded', decidedBy: s.by ?? 'config', agentId: s.helper ? 'ff17-incident-h' : null, agentName: s.helper ?? null,
          client: 'claude-code', machineName: machine(who),
        });
      }
    }
    await db.execute(sql`
      INSERT INTO reply_outcome_sessions (session_id, surface, source, user_id, last_at, turns, judged, status, attempts, model, judged_at)
      VALUES (${sid}, 'code', 'otel', ${who}, ${start + 140}, 2, 1, 'judged', 0, ${MODEL}, ${nowS}) ON CONFLICT (session_id) DO UPDATE SET last_at = EXCLUDED.last_at`);
  }
  console.log(`${n} agent actions, one session of them a made-up incident.`);
}

/** The incident's kind of work, once its session's figures exist (its own connection, so after the parts are saved). */
async function gradeIncident(db: Db): Promise<void> {
  await rollupCodeSessionStats();
  await db.execute(sql`
    INSERT INTO code_session_classifications (session_id, user_id, work_type, tier, confidence, classifier_model, classified_at)
    SELECT session_id, user_id, 'infrastructure', 2, 0.9, ${MODEL}, last_at + 3600 FROM code_session_stats WHERE session_id = 'ff17-incident'
    ON CONFLICT DO NOTHING`);
}

(async () => {
  const client = await getTypedClient();
  // One part failing leaves the others in place.
  let bad = 0;
  for (const part of [answers, pullRequests, agentActions]) {
    // In one transaction: thousands of small writes, saved once.
    try { await client.transaction(async tx => { await part(tx as unknown as Db); }); } catch (e) { bad++; console.error(`${part.name} failed: ${(e as Error).message}`); }
  }
  try { await gradeIncident(client as unknown as Db); } catch (e) { bad++; console.error(`gradeIncident failed: ${(e as Error).message}`); }
  process.exit(bad ? 1 : 0);
})();
