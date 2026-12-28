// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Who is doing a use case, judged by the work.
 *
 * For each finished session (idle 30 minutes): Claude Cowork and ChatGPT as Work,
 * Claude Code and Codex as Code, Claude Chat as Chat; whose person's
 * department has live use cases (confirmed or candidate; a use case with no
 * department applies to everyone), a model reads up to six of the session's
 * prompts, cleaned and spread across the session, plus the tools used, and
 * says which of those use cases the session is an instance of: none, one or
 * several. A session that runs a use case's own codified skill is a match
 * without asking. Answers are written to the same weekly
 * match table the tracker filled before, so lifecycle, hours, governance,
 * skill drafting and the frontier pages read them unchanged.
 *
 * Judged again when the session has new activity, or when the use cases it is
 * judged against change (candidate_key), which is also how a newly confirmed
 * use case gets its 13 weeks of history. An archived use case is not judged
 * against, and keeps the matches it had. A run takes JUDGE_AT_A_TIME sessions
 * after another, newest first and several calls at once, until none is left or
 * its time is up.
 *
 * Validated read-only before this was built: 893 sessions in
 * four departments, 91 calls, no prose or cut-off replies, about 28 of 30
 * matches right, where tool matching had 66 sessions for a process with 3.
 */
import { createHash } from 'node:crypto';
import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import { createAnthropicClient, LONG_AI_CALL_TIMEOUT_MS } from '@/lib/anthropic/client';
import { extractText } from '@/lib/anthropic/constants';
import { getAllConfig, getConfigValue, setConfigValue } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { loginJoinSql } from '@/lib/pulse/department-members';
import { rawAll } from '@/lib/db/raw';
import { schema } from '@/lib/db/schema';
import { BULK_CALL_OPTIONS, countsAsTry, inTurn, READERS, runBulkCalls, runError } from '@/lib/anthropic/bulk-calls';
import { weekStart } from '@/lib/pulse/period';
import { chunk, recomputeWeekImpact } from '@/lib/usecases/impact-rollup';
import { cleanPromptText, formatClues, PROMPT_READ_CHARS, stripIdentity } from '@/lib/usecases/prompt-text';
import { loadSessionClues } from '@/lib/usecases/process-corpus';
import { listUseCases, type UseCase } from '@/lib/usecases/queries';
import { realDepartments } from '@/lib/usecases/departments';
import { matchDepartments } from '@/lib/usecases/department-names';
import { addSessionMatch, refreshWeekFromJunction, removeSessionMatches } from '@/lib/usecases/weeks';
import { signalMatches } from '@/lib/usecases/signal-match';
import { thinkingOff } from '@/lib/anthropic/thinking';
import { getClaudeCredential } from '@/lib/anthropic/credential';

export const JUDGE_IDLE_SECS = 30 * 60;
export const JUDGE_WINDOW_DAYS = 91; // 13 weeks: the governance window, and the history a newly confirmed use case gets
/** Sessions read together: loaded, judged and saved before the next ones. */
export const JUDGE_AT_A_TIME = 400;
export const JUDGE_BATCH = 10;
/**
 * Claude Chat conversations that ended more than a day ago, read in a day: about 200 calls. Those that
 * finish while the hub is running are read within the hour, so older ones are history just imported,
 * or being read again because a use case changed, and a large hub's are spread over days.
 */
export const CHAT_BACKLOG_A_DAY = 2000;
export const JUDGE_MAX_TOKENS = 4000;
const PROMPTS_PER_SESSION = 6;
const PROMPT_CHARS = 400;
const REASON_CHARS = 200;
const IN_CHUNK = 500;

// ─── Pure parts ──────────────────────────────────────────────────────────────

/** Up to six prompts spread across the session: the first two, two from the middle, the last two. */
export function spreadPrompts<T>(items: T[]): T[] {
  if (items.length <= PROMPTS_PER_SESSION) return items;
  const m = Math.floor(items.length / 2);
  return [items[0], items[1], items[m - 1], items[m], items[items.length - 2], items[items.length - 1]];
}

export interface JudgeCandidate { id: string; title: string; description: string | null; keywords: string[] }

/** Changes when any use case a session is judged against is added, removed or reworded, so the session is judged again. */
export function candidateKey(cands: JudgeCandidate[]): string {
  const canon = [...cands]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(c => [c.id, c.title, c.description ?? '', [...c.keywords].sort().join('|')]);
  return createHash('sha256').update(JSON.stringify(canon)).digest('hex').slice(0, 32);
}

export const JUDGE_SYSTEM = `You classify work sessions. Each session is one person's conversation with their AI assistant. You are given the recurring pieces of work (use cases) for the person's department, each with an id, a title, a description and some phrases people use for it, and a batch of sessions: prompts sampled from across each session, plus the tools seen and, where known, the files uploaded, the files made and the connector actions, as clues.
For each session list every use case it is genuinely an instance of: none, one, or several (one long session can cover more than one job).
A session counts only if the work itself is that use case: judge by what the work is about, its subject and its output. Match the specific job described, not its general area: the session must produce that use case's kind of output for that purpose. Other work in the same area, a general question about the topic, or preparing for or following up on something different does not count. Being scheduled, automated or run without the user present never makes a session an instance of a use case, and neither does using similar tools or touching a related topic. A scheduled task matches only if its own task (its name and instructions) is that use case. Tools, files and actions are clues, never sufficient alone; a file made is good evidence of what the work produced. When unsure, leave it out.
Return one entry per session: s = the session number, why = at most twelve words on what the session's work was, written first, then p = the use case ids that work is an instance of (empty for none).`;

export const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        // why before p: the reply is written in this order, so the model says what the work was before it decides (production proof run: with p first, a reply read "not a provisioning request" and still matched it).
        properties: { s: { type: 'integer' }, why: { type: 'string' }, p: { type: 'array', items: { type: 'string' } } },
        required: ['s', 'why', 'p'],
        additionalProperties: false,
      },
    },
  },
  required: ['results'],
  additionalProperties: false,
} as const;

export interface JudgeSessionInput {
  surface: string;
  prompts: string[];
  tools: string[];
  /** formatClues(): files uploaded, files made, connector actions; '' or absent when none. */
  clues?: string;
}

/** The user message for one batch. Use cases get short ids (U1, U2...) so the reply cannot name anything else. */
export function buildJudgeMessage(department: string | null, cands: JudgeCandidate[], sessions: JudgeSessionInput[]): string {
  const ucs = cands.map((c, i) => {
    const kw = c.keywords.length ? ` Phrases: ${c.keywords.map(k => JSON.stringify(k)).join(', ')}.` : '';
    return `U${i + 1}: ${c.title} :: ${c.description ?? ''}${kw}`;
  }).join('\n');
  const body = sessions.map((s, j) =>
    `Session ${j + 1} (${s.surface}, ${s.prompts.length} prompts):\n`
    + spreadPrompts(s.prompts).map(p => `  prompt: ${JSON.stringify(p.slice(0, PROMPT_CHARS))}`).join('\n')
    + `\n  tools: ${s.tools.length ? s.tools.join(', ') : 'none'}`
    + (s.clues ? `\n  ${s.clues}` : ''),
  ).join('\n\n');
  return `Department: ${department ?? 'none'}\nUse cases:\n${ucs}\n\nSessions:\n${body}`;
}

/** Per session in the batch: the matched use case ids and the reason, or null when the reply left the session out. */
export function parseJudgeReply(text: string, cands: JudgeCandidate[], batchSize: number): Array<{ ids: string[]; why: string } | null> | null {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return null; }
  const results = (parsed as { results?: unknown })?.results;
  if (!Array.isArray(results)) return null;
  const byShort = new Map(cands.map((c, i) => [`U${i + 1}`, c.id]));
  const out: Array<{ ids: string[]; why: string } | null> = Array.from({ length: batchSize }, () => null);
  for (const r of results) {
    const o = r as { s?: unknown; p?: unknown; why?: unknown };
    if (typeof o.s !== 'number' || o.s < 1 || o.s > batchSize) continue;
    const ids = Array.isArray(o.p)
      ? [...new Set(o.p.filter((x): x is string => typeof x === 'string').map(x => byShort.get(x.trim())).filter((x): x is string => !!x))]
      : [];
    out[o.s - 1] = { ids, why: typeof o.why === 'string' ? o.why : '' };
  }
  return out;
}

/** True when a telemetry skill name is the codified skill (exact, or its suffix after a marketplace prefix; case-insensitive). */
export function isCodifiedSkill(skillName: string, telemetryName: string): boolean {
  return signalMatches(new Set([skillName]), telemetryName);
}

// ─── The job ─────────────────────────────────────────────────────────────────

interface LiveUseCase { uc: UseCase; cand: JudgeCandidate; skillName: string | null }

interface ReadySession {
  surface: 'cowork' | 'code' | 'chat';
  session_id: string;
  user_id: string;
  dept: string | null;
  first_at: number;
  last_at: number;
  j_ids: string | null;
  j_skill: string | null;
  /** A Claude Chat conversation that ended more than a day ago. */
  backlog: boolean;
}

/** How many Claude Chat conversations of the backlog may still be read today. */
export interface ChatBacklog { room: number }

export interface JudgeRunResult {
  considered: number;
  judged: number;
  matchedSessions: number;
  failedBatches: number;
  /** Sessions are still waiting: the run was out of time. */
  more: boolean;
  apiError?: string;
}

function parseIds(raw: string | null): string[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []; } catch { return []; }
}

/** The use cases sessions are judged against; the ids of the archived ones, whose past matches stay as they are; and every id there is. */
async function loadLiveUseCases(): Promise<{ live: LiveUseCase[]; archived: Set<string>; ids: Set<string> }> {
  // `ids` also tells a use case that no longer covers a session from one that was deleted.
  const all = await listUseCases();
  const ids = new Set(all.map(u => u.id));
  const archived = new Set(all.filter(u => u.status === 'archived').map(u => u.id));
  // Departments in the spelling people's records use, so one saved as "finance" still finds Finance.
  const real = await realDepartments();
  const ucs = all.filter(u => u.status !== 'archived').map(u => {
    const { known, unknown } = matchDepartments(u.departments, real);
    return { ...u, departments: [...known, ...unknown] };
  });
  if (ucs.length === 0) return { live: [], archived, ids };
  const client = await getTypedClient();
  const d = schema.useCaseSkillDrafts;
  const drafts = await client.select({ id: d.use_case_id, name: d.skill_name }).from(d).where(isNotNull(d.downloaded_at));
  const skillByUc = new Map(drafts.map(r => [r.id, r.name]));
  return { archived, ids, live: ucs.map(uc => ({
    uc,
    cand: { id: uc.id, title: uc.title, description: uc.description ?? null, keywords: uc.keywords ?? [] },
    skillName: skillByUc.get(uc.id) ?? null,
  })) };
}

/** The live use cases a session is judged against: its department's, plus any with no department; narrowed by a use case's surfaces when set. */
function candidatesFor(live: LiveUseCase[], dept: string | null, surface: string): LiveUseCase[] {
  return live.filter(l =>
    (l.uc.departments.length === 0 || (dept !== null && l.uc.departments.includes(dept)))
    && (l.uc.surfaces.length === 0 || l.uc.surfaces.includes(surface)));
}

/** What a department's sessions are judged against: the use cases and their key. */
interface CandidateSet { cands: LiveUseCase[]; key: string }

/** The use cases for each surface and department. Departments no use case names share one set per surface (dept null). */
function candidateSets(live: LiveUseCase[]): { of: (surface: string, dept: string | null) => CandidateSet; rows: Array<{ surface: string; dept: string | null; key: string; count: number }> } {
  const depts = new Set(live.flatMap(l => l.uc.departments).filter(d => typeof d === 'string'));
  const sets = new Map<string, CandidateSet>();
  const rows: Array<{ surface: string; dept: string | null; key: string; count: number }> = [];
  const id = (surface: string, dept: string | null) => JSON.stringify([surface, dept]);
  for (const surface of ['cowork', 'code', 'chat']) {
    for (const dept of [null, ...depts]) {
      const cands = candidatesFor(live, dept, surface);
      const key = candidateKey(cands.map(c => c.cand));
      sets.set(id(surface, dept), { cands, key });
      rows.push({ surface, dept, key, count: cands.length });
    }
  }
  return { rows, of: (surface, dept) => sets.get(id(surface, dept !== null && depts.has(dept) ? dept : null))! };
}

/**
 * Finished sessions that need judging, newest first: never judged, with new
 * activity, judged against use cases that have since changed, or recorded
 * without a model answer (content was off, or no key) now that Claude can read it. A session with no use case to
 * judge against counts only while it still holds an earlier match to undo.
 * Claude Chat conversations that ended more than a day ago come last, and only as many as there is room for.
 */
export async function loadWaitingSessions(nowS: number, sets: ReturnType<typeof candidateSets>['rows'], canRead: boolean, skip: ReadonlySet<string>, chat: ChatBacklog): Promise<ReadySession[]> {
  const client = await getTypedClient();
  const since = nowS - JUDGE_WINDOW_DAYS * 86400;
  const idleBefore = nowS - JUDGE_IDLE_SECS;
  // Looked up by surface and department in the query: named departments, and everyone else's set.
  const named: Record<string, Record<string, { key: string; n: number }>> = {};
  const rest: Record<string, { key: string; n: number }> = {};
  for (const k of sets) {
    if (k.dept === null) rest[k.surface] = { key: k.key, n: k.count };
    else (named[k.surface] ??= {})[k.dept] = { key: k.key, n: k.count };
  }
  const backlogRoom = canRead ? chat.room : JUDGE_AT_A_TIME;
  const query = sql`
    WITH chat AS MATERIALIZED (
      -- Claude Chat conversations have no session row: their times are their prompts'.
      SELECT session_id, MIN(user_id) AS user_id, MAX(occurred_at) AS last_at
        FROM cowork_messages
       WHERE surface = 'chat' AND message_type = 'cowork_user_message' AND occurred_at >= ${since}
         AND user_id IS NOT NULL AND session_id IS NOT NULL
       GROUP BY session_id
    ),
    s AS (
      SELECT 'cowork' AS surface, session_id, user_id, first_event_at AS first_at, last_event_at AS last_at
        FROM cowork_session_stats
       WHERE user_id IS NOT NULL AND last_event_at IS NOT NULL AND last_event_at >= ${since} AND last_event_at < ${idleBefore}
      UNION ALL
      SELECT 'code', session_id, user_id, first_at, last_at
        FROM code_session_stats
       WHERE user_id IS NOT NULL AND last_at >= ${since} AND last_at < ${idleBefore}
      UNION ALL
      -- ChatGPT conversations: no cowork_session_stats row; their times come
      -- from chatgpt_session_time. Judged as Work ('cowork'), as Work Pulse does.
      SELECT 'cowork', session_id, user_id, first_at, last_at
        FROM chatgpt_session_time
       WHERE last_at >= ${since} AND last_at < ${idleBefore}
      UNION ALL
      SELECT 'chat', session_id, user_id, NULL, last_at FROM chat WHERE last_at < ${idleBefore}
    ),
    people AS MATERIALIZED (
      -- One department a person, also when two accounts are linked to them:
      -- two would have the session judged against each in turn, for ever.
      SELECT u.id, COALESCE(NULLIF(TRIM(au.department), ''), NULLIF(TRIM(u.department), '')) AS dept
        FROM users u ${loginJoinSql(sql`u.id`)}
    ),
    placed AS (
      SELECT s.surface, s.session_id, s.user_id, s.first_at, s.last_at, p.dept,
             COALESCE(${JSON.stringify(named)}::jsonb -> s.surface -> p.dept, ${JSON.stringify(rest)}::jsonb -> s.surface) AS k
        FROM s LEFT JOIN people p ON p.id = s.user_id
      OFFSET 0
    ),
    waiting AS MATERIALIZED (
      SELECT s.surface, s.session_id, s.user_id, s.first_at, s.last_at, s.dept, j.use_case_ids AS j_ids, j.skill_matched_ids AS j_skill,
             s.surface = 'chat' AND s.last_at < ${nowS - 86400} AS backlog
        FROM placed s
        LEFT JOIN use_case_session_judgements j ON j.session_id = s.session_id
       WHERE ((s.k ->> 'n')::int > 0 OR COALESCE(j.use_case_ids, '[]') <> '[]' OR COALESCE(j.skill_matched_ids, '[]') <> '[]')
         AND (j.last_event_at IS NULL OR j.last_event_at < s.last_at OR j.candidate_key IS DISTINCT FROM (s.k ->> 'key')
              OR (${canRead} AND j.model IS NULL AND COALESCE(j.prompt_count, 0) > 0 AND (s.k ->> 'n')::int > 0))
         ${skip.size ? sql`AND s.session_id <> ALL(${sql.param([...skip])}::text[])` : sql``}
    )
    SELECT w.surface, w.session_id, w.user_id, w.last_at, w.dept, w.j_ids, w.j_skill, w.backlog,
           COALESCE(w.first_at, (SELECT MIN(m.occurred_at) FROM cowork_messages m
             WHERE w.surface = 'chat' AND m.session_id = w.session_id AND m.surface = 'chat' AND m.message_type = 'cowork_user_message'), w.last_at) AS first_at
      FROM ((SELECT * FROM waiting WHERE NOT backlog ORDER BY last_at DESC LIMIT ${JUDGE_AT_A_TIME})
            UNION ALL
            (SELECT * FROM waiting WHERE backlog ORDER BY last_at DESC LIMIT ${backlogRoom})) w
     ORDER BY w.backlog, w.last_at DESC
     LIMIT ${JUDGE_AT_A_TIME}`;
  // Postgres cannot tell how many chats the first step gives, and could join them to every person in
  // turn, for minutes. Without nested loops it reads each table once. Compiling the query (jit) takes longer than running it.
  const rows = await client.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL enable_nestloop = off`);
    await tx.execute(sql`SET LOCAL jit = off`);
    return rawAll<Record<string, unknown>>(tx, query);
  });
  return rows.map(r => ({
    surface: r.surface as ReadySession['surface'],
    session_id: String(r.session_id),
    user_id: String(r.user_id),
    dept: r.dept == null ? null : String(r.dept),
    first_at: Number(r.first_at),
    last_at: Number(r.last_at),
    j_ids: r.j_ids == null ? null : String(r.j_ids),
    j_skill: r.j_skill == null ? null : String(r.j_skill),
    backlog: r.backlog === true,
  }));
}

async function sessionsStillThere(ids: string[]): Promise<Set<string>> {
  const client = await getTypedClient();
  const list = sql`${sql.param(ids)}::text[]`;
  const rows = await rawAll<{ session_id: string }>(client, sql`
    SELECT session_id FROM cowork_session_stats WHERE session_id = ANY(${list})
    UNION SELECT session_id FROM code_session_stats WHERE session_id = ANY(${list})
    UNION SELECT session_id FROM chatgpt_session_time WHERE session_id = ANY(${list})
    UNION SELECT session_id FROM cowork_messages WHERE surface = 'chat' AND session_id = ANY(${list})`);
  return new Set(rows.map(r => r.session_id));
}

async function loadPromptsAndTools(sessionIds: string[]): Promise<{ prompts: Map<string, string[]>; tools: Map<string, string[]> }> {
  const client = await getTypedClient();
  const prompts = new Map<string, string[]>();
  const tools = new Map<string, Set<string>>();
  for (const ids of chunk(sessionIds, IN_CHUNK)) {
    const cm = schema.coworkMessages;
    const rows = await client
      .select({ session_id: cm.session_id, content: sql<string | null>`LEFT(${cm.content_full}, ${PROMPT_READ_CHARS})`, at: cm.occurred_at })
      .from(cm)
      .where(and(
        inArray(cm.session_id, ids),
        inArray(cm.message_type, ['cowork_user_message', 'code_user_message']),
        isNotNull(cm.content_full),
      ))
      .orderBy(cm.occurred_at);
    for (const r of rows) {
      const text = cleanPromptText(r.content);
      if (!text || !r.session_id) continue;
      const list = prompts.get(r.session_id) ?? [];
      list.push(text);
      prompts.set(r.session_id, list);
    }
    const si = schema.coworkSkillInvocations;
    const mi = schema.coworkMcpInvocations;
    const skills = await client.select({ s: si.session_id, v: si.skill_name }).from(si).where(inArray(si.session_id, ids));
    const mcps = await client.select({ s: mi.session_id, v: mi.mcp_server }).from(mi).where(inArray(mi.session_id, ids));
    for (const r of [...skills, ...mcps]) {
      if (!r.s || !r.v) continue;
      const set = tools.get(r.s) ?? new Set<string>();
      set.add(r.v);
      tools.set(r.s, set);
    }
  }
  return { prompts, tools: new Map([...tools].map(([k, v]) => [k, [...v].sort()])) };
}

/**
 * One judging run. Never throws for a model failure: an API error stops the
 * run and is returned as apiError (nothing more is attempted; sessions not yet
 * judged wait for the next run); an unreadable or cut-off batch is counted in
 * failedBatches and retried next run. The caller turns either into a job
 * failure so it shows in System health.
 */
export async function runUseCaseJudgeJob(opts?: { nowS?: number; mayContinue?: () => boolean }): Promise<JudgeRunResult> {
  const nowS = opts?.nowS ?? Math.floor(Date.now() / 1000);
  const mayContinue = opts?.mayContinue ?? (() => true);
  const result: JudgeRunResult = { considered: 0, judged: 0, matchedSessions: 0, failedBatches: 0, more: false };
  const tried = new Set<string>(); // each session once a run, whatever came of it
  const chat: ChatBacklog = { room: await chatBacklogRoom(nowS) };
  while (!result.apiError) {
    if ((await getConfigValue('useCasesEnabled')) !== 'true') break;
    const { taken, left } = await judgeNextSessions(nowS, mayContinue, tried, result, chat);
    if (left || !mayContinue()) { result.more = left || taken === JUDGE_AT_A_TIME; break; }
    if (taken < JUDGE_AT_A_TIME) break;
  }
  // Nothing is stored for a session Claude could not read, so it is asked again next run. When that
  // is much of the work, wait for the usual hour rather than pay to ask again straight away.
  if (result.failedBatches * JUDGE_BATCH > result.judged) result.more = false;
  return result;
}

const utcDay = (nowS: number) => new Date(nowS * 1000).toISOString().slice(0, 10);

/** How many of today's CHAT_BACKLOG_A_DAY are left. Kept as "day:count", counted when sent, so a reply that could not be read counts too. */
async function chatBacklogRoom(nowS: number): Promise<number> {
  const [day, n] = ((await getConfigValue('useCaseJudgeChatRead')) ?? '').split(':');
  return Math.max(0, CHAT_BACKLOG_A_DAY - (day === utcDay(nowS) ? Number(n) || 0 : 0));
}

/** Judges and saves the next JUDGE_AT_A_TIME waiting sessions: how many there were, and whether time ran out before all were read. */
async function judgeNextSessions(nowS: number, mayContinue: () => boolean, tried: Set<string>, result: JudgeRunResult, chat: ChatBacklog): Promise<{ taken: number; left: boolean }> {
  // Read afresh each time: a use case added or reworded during a long run counts from here on.
  const cfg = await getAllConfig() as unknown as Record<string, string | undefined>;
  const contentOn = cfg.useCasesSuggestUseContent === 'true';
  const model = (cfg.useCaseJudgeModel ?? '').trim() || 'claude-sonnet-5';
  const apiKey = contentOn ? await getClaudeCredential() : '';
  const { live, archived, ids: known } = await loadLiveUseCases();
  const sets = candidateSets(live);

  const todo = (await loadWaitingSessions(nowS, sets.rows, !!apiKey, tried, chat)).map(s => ({
    s, ...sets.of(s.surface, s.dept), prev: [...new Set([...parseIds(s.j_ids), ...parseIds(s.j_skill)])],
  }));
  if (todo.length === 0) return { taken: 0, left: false };
  result.considered += todo.length;
  for (const t of todo) tried.add(t.s.session_id);

  const { prompts, tools } = await loadPromptsAndTools(todo.map(t => t.s.session_id));
  const clues = await loadSessionClues(todo.map(t => t.s.session_id));

  // Judge in batches of sessions that share the same use cases.
  const verdicts = new Map<string, { ids: string[]; why: string | null; judged: boolean }>();
  const groups = new Map<string, typeof todo>();
  for (const t of todo) {
    const g = groups.get(t.key) ?? [];
    g.push(t);
    groups.set(t.key, g);
  }
  const client = apiKey ? createAnthropicClient(apiKey, { timeoutMs: LONG_AI_CALL_TIMEOUT_MS }) : null;
  const off = thinkingOff(model);
  const batches: Array<{ cands: JudgeCandidate[]; sessions: typeof todo }> = [];
  for (const group of groups.values()) {
    const cands = group[0].cands.map(c => c.cand);
    const readable = group.filter(t => client && cands.length > 0 && (prompts.get(t.s.session_id)?.length ?? 0) > 0);
    const cannotRead = new Set(group).difference(new Set(readable));
    for (const t of cannotRead) verdicts.set(t.s.session_id, { ids: [], why: null, judged: false });
    for (const sessions of chunk(readable, JUDGE_BATCH)) batches.push({ cands, sessions });
  }
  let unread = batches;
  while (unread.length > 0 && !result.apiError && mayContinue()) {
    const run = await runBulkCalls(READERS, inTurn(unread), ({ cands, sessions }) => client!.messages.create({
      model, max_tokens: JUDGE_MAX_TOKENS, system: JUDGE_SYSTEM,
      messages: [{ role: 'user', content: buildJudgeMessage(sessions[0].s.dept, cands, sessions.map(t => ({
        surface: t.s.surface, prompts: prompts.get(t.s.session_id) ?? [], tools: tools.get(t.s.session_id) ?? [],
        clues: formatClues(clues.get(t.s.session_id)),
      }))) }],
      output_config: { format: { type: 'json_schema', schema: JUDGE_SCHEMA }, ...(off.effort ? { effort: off.effort } : {}) },
      ...(off.thinking ? { thinking: off.thinking } : {}),
    }, BULK_CALL_OPTIONS), async ({ cands, sessions }, res) => {
      const parsed = res.stop_reason === 'max_tokens' ? null : parseJudgeReply(extractText(res), cands, sessions.length);
      if (!parsed) { result.failedBatches++; return; }
      sessions.forEach((t, k) => {
        const v = parsed[k];
        if (v) verdicts.set(t.s.session_id, { ids: v.ids, why: stripIdentity(v.why).slice(0, REASON_CHARS) || null, judged: true });
      });
    }, { mayContinue });
    // A batch Claude refused while answering others is left for the next run; any other failure stops this one.
    result.apiError = runError(run);
    result.failedBatches += run.failures.filter(f => countsAsTry(run, f.error)).length;
    unread = run.unsent; // a few quick refusals can stop a run that others then answered
  }

  const backlogRead = batches.filter(b => !unread.includes(b)).flatMap(b => b.sessions).filter(t => t.s.backlog).length;
  if (backlogRead > 0) {
    chat.room -= backlogRead;
    await setConfigValue('useCaseJudgeChatRead', `${utcDay(nowS)}:${CHAT_BACKLOG_A_DAY - chat.room}`);
  }

  // Write: the judgement row first (week recounts read its prompt count), then the weekly matches.
  const touched = new Map<string, Set<number>>();
  const touch = (uc: string, wk: number) => { const s = touched.get(uc) ?? new Set<number>(); s.add(wk); touched.set(uc, s); };
  const db = await getTypedClient();
  const jt = schema.useCaseSessionJudgements;
  const still = await sessionsStillThere(todo.map(t => t.s.session_id));
  for (const t of todo) {
    if (!still.has(t.s.session_id)) continue; // erased while Claude was reading
    const v = verdicts.get(t.s.session_id);
    // Not reached (API error stopped the run) or an unreadable batch: leave it for the next run.
    if (!v) continue;
    const candIds = new Set(t.cands.map(c => c.uc.id));
    const sessionTools = tools.get(t.s.session_id) ?? [];
    const skillIds = t.cands
      .filter(c => c.skillName && sessionTools.some(name => isCodifiedSkill(c.skillName!, name)))
      .map(c => c.uc.id);
    // Judged sessions take the model's answer; a session that could not be judged
    // (content off, no readable prompt) keeps its earlier answer.
    const judgedIds = v.judged ? v.ids : parseIds(t.s.j_ids).filter(id => candIds.has(id));
    const next = [...new Set([...judgedIds, ...skillIds])].filter(id => candIds.has(id));
    const wk = weekStart(t.s.first_at);
    // Kept as they were, on the judgement and in the weeks: an archived use case's sessions, so
    // un-archiving it goes on from there; and, for a session nobody can read again, every match it
    // had, whatever departments or products the use case has been given since.
    const unreadable = !v.judged && !(client && (prompts.get(t.s.session_id)?.length ?? 0) > 0);
    const keeps = (id: string) => archived.has(id) || (unreadable && known.has(id));
    const keep = (raw: string | null, now: string[]) => parseIds(raw).filter(id => keeps(id) && !now.includes(id));
    const row = {
      surface: t.s.surface,
      user_id: t.s.user_id,
      department: t.s.dept,
      use_case_ids: JSON.stringify([...judgedIds, ...keep(t.s.j_ids, judgedIds)]),
      skill_matched_ids: JSON.stringify([...skillIds, ...keep(t.s.j_skill, skillIds)]),
      reason: v.judged ? v.why : null,
      candidate_key: t.key,
      prompt_count: prompts.get(t.s.session_id)?.length ?? 0,
      first_event_at: t.s.first_at,
      last_event_at: t.s.last_at,
      model: v.judged ? model : null,
      judged_at: nowS,
    };
    await db.insert(jt).values({ session_id: t.s.session_id, ...row })
      .onConflictDoUpdate({ target: jt.session_id, set: row });
    for (const uc of t.prev.filter(id => !next.includes(id) && !keeps(id))) {
      for (const w of await removeSessionMatches(uc, t.s.session_id)) touch(uc, w);
    }
    for (const uc of next) {
      touch(uc, await addSessionMatch(uc, wk, t.s.user_id, t.s.session_id));
    }
    if (v.judged) result.judged++;
    if (next.length) result.matchedSessions++;
  }

  // New matches change a use case's adoption stage: ask the next scheduler
  // cycle to refresh it, so a just-confirmed use case does not show its
  // sessions beside "Not seen" until the hourly tracker run.
  if (touched.size > 0) await setConfigValue('useCasesTrackerLastRun', '');

  // Recount each touched week, oldest first per use case (the impact rollup
  // attributes a straddling session to its earliest week).
  for (const [uc, weeks] of touched) {
    for (const wk of [...weeks].sort((a, b) => a - b)) {
      try {
        await refreshWeekFromJunction(uc, wk);
        await recomputeWeekImpact(uc, wk);
      } catch (err) {
        console.error(`[UseCaseJudge] week recount failed for ${uc}/${wk}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  return { taken: todo.length, left: unread.length > 0 && !result.apiError };
}
