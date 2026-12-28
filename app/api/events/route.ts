// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. The three
// audit-projection helpers below are dynamic multi-JOIN, multi-filter reads
// (one with a derived-table subquery) — kept as raw `sql` templates through
// rawAll() (mirrors lib/db/queries.ts's getDepartmentBreakdown
// precedent for "aliased LEFT JOIN derived tables, clearer as raw SQL").
// Every `${value}` interpolation is a bound parameter (drizzle-orm's
// sql tag), never string concatenation. The free-text search uses
// ILIKE via sql.raw() (Postgres LIKE is case-sensitive). Aggregates from the
// per-session `cam` lookup (SUM(...) AS total_commits/total_errors) and
// cowork_session_stats.total_cost_usd (numeric() on pg) are Number()-coerced,
// since Postgres returns them as strings.
import { NextRequest, NextResponse } from 'next/server';
import { sql, type SQL } from 'drizzle-orm';
import { getComplianceEvents, getComplianceEventById } from '@/lib/db/queries';
import { getTypedClient } from '@/lib/db/client';
import { getAdminSession, canAccessAuditLog } from '@/lib/auth/admin-auth';
import { departmentMembersSql, loginJoinSql } from '@/lib/pulse/department-members';
import { lacksDepartment, noDepartmentResponse } from '@/lib/auth/content-access';
import { rawAll } from '@/lib/db/raw';
import { canSeePromptText, grantPage } from '@/lib/auth/nav-access';
import { errorResponse, logError } from '@/lib/api/errors';
import { logAccess } from '@/lib/audit/log';
import { getCodeModelRates, priceModelsJson, priceTokens } from '@/lib/pulse/code/rates';
import { isOpenAiSource, type OpenAiSource } from '@/lib/openai/sources';
import { isProductId, type ProductId } from '@/lib/dashboard/vendor';
import { productClause, vendorClause } from '@/lib/dashboard/product-sql';
import { chatgptSessionShares } from '@/lib/finance/spend-review-openai';
import { PRODUCT_ORDER, productsIn } from '@/lib/pulse/cowork/products';

/** Case-insensitive LIKE: ILIKE, since Postgres LIKE is case-sensitive. */
function likeKeyword(): SQL {
  return sql.raw('ILIKE');
}

/** The person's name or email matches: `u` is their activity record, `au` their login account. */
function personMatches(like: string): SQL {
  const kw = likeKeyword();
  return sql`(u.display_name ${kw} ${like} OR u.email ${kw} ${like} OR au.display_name ${kw} ${like})`;
}

/**
 * Newest first, then by id, so rows recorded in the same second keep one order from page to page.
 * The queries sort ids byte by byte (COLLATE "C") to give the order the merge gives.
 */
function newestFirst(a: { id: string; occurred_at: number }, b: { id: string; occurred_at: number }): number {
  return b.occurred_at - a.occurred_at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CoworkEventRow {
  id: string;
  /** Claude in Office app (migration 0039); NULL = Cowork or Code. */
  product?: string | null;
  session_id: string;
  user_id: string | null;
  message_type: string;
  role: string | null;
  content_preview: string | null;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  surface: string | null;
  source: string | null;
}

interface ChatEventRow {
  id: string;
  session_id: string;
  user_id: string | null;
  content_full: string | null;
  content_preview: string | null;
  flagged: number;
  flag_reason: string | null;
  pii_verdict_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  source: string;
}

/**
 * App filter values the Audit Log accepts: Cowork alone, any Claude in Office
 * app, any Claude in Google app, or one app.
 */
const AUDIT_APPS = new Set<string>(['cowork', 'office', 'google', ...PRODUCT_ORDER.filter(p => p !== 'cowork')]);

/**
 * Get cowork messages projected into the same shape as compliance events,
 * so the audit log can show them inline.
 */
async function getCoworkEventsForAudit(filters: {
  userId?: string;
  department?: string;
  flaggedOnly?: boolean;
  dateFrom?: number;
  dateTo?: number;
  limit?: number;
  offset?: number;
  surface?: string;
  /** A stored source, or 'openai' for all three OpenAI sources. */
  source?: string;
  product?: ProductId;
  search?: string;
  /** Work Pulse app: 'cowork' (Cowork only), 'office' / 'google' (any app in that group) or one app. */
  app?: string;
}): Promise<Array<{
  id: string;
  user_id: string;
  department: string | null;
  event_type: string;
  surface: string;
  content_preview: string | null;
  metadata: string | null;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  session_id: string;
  _source: string;
}>> {
  try {
    const client = await getTypedClient();
    const conditions: SQL[] = [];

    if (filters.userId) conditions.push(sql`cm.user_id = ${filters.userId}`);
    if (filters.department) conditions.push(sql`cm.user_id IN (${departmentMembersSql(filters.department)})`);
    if (filters.flaggedOnly) conditions.push(sql`cm.flagged = 1`);
    if (filters.dateFrom) conditions.push(sql`cm.occurred_at >= ${filters.dateFrom}`);
    if (filters.dateTo) conditions.push(sql`cm.occurred_at <= ${filters.dateTo}`);
    if (filters.surface) conditions.push(sql`cm.surface = ${filters.surface}`);
    // Claude Chat prompts (surface 'chat') are listed by getChatEventsForAudit.
    else conditions.push(sql`COALESCE(cm.surface, '') <> 'chat'`);
    // 'compliance' is Anthropic's Compliance API alone; 'openai' is OpenAI's (all three OpenAI sources).
    if (filters.source === 'openai') conditions.push(sql.raw(vendorClause('openai', 'cm.')));
    else if (filters.source) conditions.push(sql`cm.source = ${filters.source}`);
    if (filters.product) conditions.push(sql.raw(productClause(filters.product, 'cm.')));
    // App (Work Pulse): Cowork alone (Claude's, never ChatGPT Work), all of
    // Claude in Office, all of Claude in Google, or one app.
    if (filters.app === 'cowork') conditions.push(sql.raw(`cm.product IS NULL AND ${vendorClause('claude', 'cm.')}`));
    else if (filters.app === 'office' || filters.app === 'google') {
      const apps = productsIn(filters.app);
      conditions.push(sql`cm.product IN (${sql.join(apps.map(a => sql`${a}`), sql`, `)})`);
    }
    else if (filters.app) conditions.push(sql`cm.product = ${filters.app}`);
    if (filters.search) {
      // UUID-shaped = exact ID match, otherwise content/user search
      if (UUID_RE.test(filters.search)) {
        conditions.push(sql`cm.id = ${filters.search}`);
      } else {
        const like = `%${filters.search}%`;
        const kw = likeKeyword();
        conditions.push(sql`(cm.content_preview ${kw} ${like} OR cm.content_full ${kw} ${like} OR cm.user_id ${kw} ${like} OR ${personMatches(like)})`);
      }
    }
    // Exclude noise: deprecated tool summaries, session-init system events, and OTel operational metadata
    conditions.push(sql`cm.message_type NOT IN ('cowork_tool_summary', 'cowork_message', 'cowork_session_init', 'cowork_tool_metadata', 'cowork_api_request', 'cowork_api_error')`);

    const where = sql`WHERE ${sql.join(conditions, sql` AND `)}`;
    const limit = filters.limit || 100;
    const offset = filters.offset || 0;

    const rows = await rawAll<CoworkEventRow & {
      content_full: string | null; user_display_name: string | null; user_department: string | null;
      total_cost_usd: number | string | null; total_input_tokens: number | string | null; total_output_tokens: number | string | null;
      tool_call_count: number | null; unique_tools: string | null; models_used: string | null;
      duration_secs: number | null; files_uploaded: string | null;
      pii_verdict_reason: string | null;
      prompt_id: string | null;
      git_branch: string | null; cwd: string | null; total_commits: number | string | null; total_errors: number | string | null;
      cached_tokens: number | string | null; code_input_tokens: number | string | null; code_output_tokens: number | string | null;
      code_tool_use_count: number | null; code_models_json: string | null; code_active_secs: number | null;
    }>(client, sql`
       SELECT cm.id, cm.session_id, cm.user_id, cm.message_type, cm.role, cm.content_preview, cm.content_full, cm.flagged, cm.flag_reason, cm.pii_verdict_reason, cm.occurred_at, cm.ingested_at, cm.surface, cm.source, cm.prompt_id, cm.product,
              cm.user_display_name, cm.user_department,
              css.total_cost_usd, css.total_input_tokens, css.total_output_tokens, css.tool_call_count, css.unique_tools, css.models_used, css.duration_secs,
              cs.files_uploaded,
              cam.git_branch, cam.cwd, cam.total_commits, cam.total_errors,
              COALESCE(cds.cache_creation_tokens + cds.cache_read_tokens, css.total_cache_creation_tokens + css.total_cache_read_tokens) AS cached_tokens,
              cds.input_tokens AS code_input_tokens, cds.output_tokens AS code_output_tokens,
              cds.tool_use_count AS code_tool_use_count, cds.models_json AS code_models_json, cds.active_secs AS code_active_secs
       FROM (
         -- The page of prompts first; the per-session figures below are then read for
         -- those rows only. Joining a derived table over every Claude Code model call
         -- made each page add up the whole of code_assistant_meta.
         SELECT cm.*, COALESCE(au.display_name, u.display_name) AS user_display_name, COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) AS user_department
         FROM cowork_messages cm
         LEFT JOIN users u ON cm.user_id = u.id
         ${loginJoinSql(sql`cm.user_id`)}
         ${where}
         ORDER BY cm.occurred_at DESC, cm.id COLLATE "C" DESC LIMIT ${limit} OFFSET ${offset}
       ) cm
       LEFT JOIN cowork_session_stats css ON css.session_id = cm.session_id
       LEFT JOIN cowork_sessions cs ON cs.id = cm.session_id
       LEFT JOIN LATERAL (
         SELECT MAX(c.git_branch) AS git_branch,
                MAX(c.cwd) AS cwd,
                SUM(COALESCE(c.commit_count, 0)) AS total_commits,
                SUM(COALESCE(c.error_count, 0)) AS total_errors
         FROM code_assistant_meta c
         WHERE c.session_id = cm.session_id
         HAVING COUNT(*) > 0
       ) cam ON TRUE
       LEFT JOIN code_session_stats cds ON cds.session_id = cm.session_id
       ORDER BY cm.occurred_at DESC, cm.id COLLATE "C" DESC
    `);

    // Code sessions don't write cowork_session_stats (css above is always
    // null for them), so cost/tokens/tool-count/duration/model come from
    // code_session_stats instead — resolved once per request, not per row.
    const codeRates = await getCodeModelRates();

    // Codex sessions: spend, tokens and models from their turns (priced from the
    // same rates table), actions from codex_actions. Their code_session_stats
    // row carries none of these, so reading it would show $0.
    const codexIds = [...new Set(rows.map(r => r.session_id).filter((id): id is string => !!id && id.startsWith('codex:')))];
    const codexStats = new Map<string, { cost: number | null; input: number; cached: number; output: number; models: string[]; actions: number }>();
    if (codexIds.length > 0) {
      const idList = sql.join(codexIds.map(id => sql`${id}`), sql`, `);
      const turns = await rawAll<{ session_id: string; model: string | null; inp: number | string; cached: number | string; outp: number | string }>(client, sql`
        SELECT session_id, model, SUM(uncached_input_tokens) AS inp, SUM(cached_input_tokens) AS cached, SUM(output_tokens) AS outp
        FROM codex_turns WHERE session_id IN (${idList}) GROUP BY session_id, model
      `);
      const actions = await rawAll<{ session_id: string; n: number | string }>(client, sql`
        SELECT session_id, COUNT(*) AS n FROM codex_actions WHERE session_id IN (${idList}) GROUP BY session_id
      `);
      for (const t of turns) {
        const e = codexStats.get(t.session_id) ?? { cost: null, input: 0, cached: 0, output: 0, models: [], actions: 0 };
        e.input += Number(t.inp);
        e.cached += Number(t.cached);
        e.output += Number(t.outp);
        if (t.model) {
          e.models.push(t.model);
          const usd = priceTokens(t.model, { inputTokens: Number(t.inp), outputTokens: Number(t.outp), cacheReadTokens: Number(t.cached), cacheCreationTokens: 0 }, codeRates);
          if (usd !== null) e.cost = (e.cost ?? 0) + usd;
        }
        codexStats.set(t.session_id, e);
      }
      for (const a of actions) {
        const e = codexStats.get(a.session_id) ?? { cost: null, input: 0, cached: 0, output: 0, models: [], actions: 0 };
        e.actions = Number(a.n);
        codexStats.set(a.session_id, e);
      }
    }

    // ChatGPT conversations: no cowork_session_stats row, so spend, tokens and
    // models come from each conversation's share of its hours' costs (an
    // estimate: OpenAI reports cost per hour), active time from
    // chatgpt_session_time. Same sharing as FinOps and Spend Review.
    const chatgptIds = [...new Set(rows.map(r => r.session_id).filter((id): id is string => !!id && id.startsWith('chatgpt:')))];
    const chatgptStats = new Map<string, { cost: number | null; input: number; cached: number; output: number; models: string[]; activeSecs: number | null }>();
    if (chatgptIds.length > 0) {
      const idList = sql.join(chatgptIds.map(id => sql`${id}`), sql`, `);
      const span = await rawAll<{ lo: number | string | null; hi: number | string | null }>(client, sql`
        SELECT MIN(occurred_at) AS lo, MAX(occurred_at) AS hi FROM openai_replies WHERE session_id IN (${idList})
      `);
      const lo = Number(span[0]?.lo ?? NaN);
      const hi = Number(span[0]?.hi ?? NaN);
      if (Number.isFinite(lo) && Number.isFinite(hi)) {
        const shared = await chatgptSessionShares(client, codeRates, Math.floor(lo / 3600) * 3600, Math.floor(hi / 3600) * 3600 + 3600, { sessionIds: chatgptIds });
        for (const [sid, e] of shared.bySession) {
          const s = { cost: null as number | null, input: 0, cached: 0, output: 0, models: [] as string[], activeSecs: null as number | null };
          for (const p of e.parts) {
            s.input += p.usage.inputTokens;
            s.cached += p.usage.cacheReadTokens;
            s.output += p.usage.outputTokens;
            if (p.model && !s.models.includes(p.model)) s.models.push(p.model);
            if (p.usd !== null) s.cost = (s.cost ?? 0) + p.usd;
          }
          chatgptStats.set(sid, s);
        }
      }
      const times = await rawAll<{ session_id: string; active_secs: number | string }>(client, sql`
        SELECT session_id, active_secs FROM chatgpt_session_time WHERE session_id IN (${idList})
      `);
      for (const t of times) {
        const s = chatgptStats.get(t.session_id) ?? { cost: null, input: 0, cached: 0, output: 0, models: [], activeSecs: null };
        s.activeSecs = Number(t.active_secs);
        chatgptStats.set(t.session_id, s);
      }
    }

    return rows.map(r => ({
      id: r.id,
      user_id: r.user_display_name || r.user_id || 'unknown',
      department: r.user_department ?? null,
      // Normalise legacy misnamed events: cowork_user_message on code surface → code_user_message
      event_type: (r.surface === 'code' && r.message_type === 'cowork_user_message') ? 'code_user_message' : r.message_type,
      surface: r.surface || 'cowork',
      product: r.product ?? null,
      content_preview: r.content_full || r.content_preview,
      metadata: JSON.stringify({ role: r.role, session_id: r.session_id }),
      flagged: r.flagged,
      flag_reason: r.flag_reason,
      pii_verdict_reason: r.pii_verdict_reason ?? null,
      occurred_at: r.occurred_at,
      ingested_at: r.ingested_at,
      session_id: r.session_id,
      prompt_id: r.prompt_id ?? null,
      _source: sourceBadge(r.source),
      session_enrichment: (() => {
        if (r.session_id?.startsWith('chatgpt:')) {
          const g = chatgptStats.get(r.session_id);
          if (!g) return null;
          return JSON.stringify({
            cost_usd: g.cost,
            input_tokens: g.input,
            cached_tokens: g.cached,
            output_tokens: g.output,
            tool_call_count: null,
            unique_tools: null,
            models_used: g.models.length > 0 ? JSON.stringify(g.models) : null,
            duration_secs: g.activeSecs,
          });
        }
        const codex = r.session_id ? codexStats.get(r.session_id) : undefined;
        if (r.session_id?.startsWith('codex:')) {
          if (!codex) return null;
          return JSON.stringify({
            cost_usd: codex.cost,
            input_tokens: codex.input,
            cached_tokens: codex.cached,
            output_tokens: codex.output,
            tool_call_count: codex.actions,
            unique_tools: null,
            models_used: codex.models.length > 0 ? JSON.stringify(codex.models) : null,
            duration_secs: r.code_active_secs ?? null,
          });
        }
        const isCode = r.surface === 'code';
        const { costUsd: codeCostUsd, models: codeModels } = isCode
          ? priceModelsJson(r.code_models_json, codeRates)
          : { costUsd: null, models: [] as string[] };
        const costUsd = isCode
          ? codeCostUsd
          // total_cost_usd is numeric() on pg -> a STRING (Postgres returns bigint and numeric as strings).
          : (r.total_cost_usd !== null && r.total_cost_usd !== undefined ? Number(r.total_cost_usd) : null);
        // bigint columns, so text too: the page adds the two, and two texts added are joined.
        const count = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));
        const inputTokens = count(isCode ? r.code_input_tokens : r.total_input_tokens);
        const outputTokens = count(isCode ? r.code_output_tokens : r.total_output_tokens);
        const toolCallCount = isCode ? r.code_tool_use_count : r.tool_call_count;
        const durationSecs = isCode ? r.code_active_secs : r.duration_secs;
        const modelsUsed = isCode ? (codeModels.length > 0 ? JSON.stringify(codeModels) : null) : r.models_used;
        if (costUsd == null && toolCallCount == null && !r.files_uploaded && !r.git_branch && inputTokens == null) {
          return null;
        }
        return JSON.stringify({
          cost_usd: costUsd,
          input_tokens: inputTokens,
          cached_tokens: Number(r.cached_tokens ?? 0),
          output_tokens: outputTokens,
          tool_call_count: toolCallCount,
          // Code doesn't capture individual tool names (only a count) — never
          // fabricate a "Tools:" list for it.
          unique_tools: isCode ? null : r.unique_tools,
          models_used: modelsUsed,
          duration_secs: durationSecs,
          files_uploaded: r.files_uploaded,
          git_branch: r.git_branch,
          cwd: r.cwd,
          // SUM(...) aggregates from the `cam` derived table come back as
          // STRINGS on pg; Number()-coerce, then collapse a falsy zero to
          // null (`|| null`).
          total_commits: (r.total_commits !== null && r.total_commits !== undefined ? Number(r.total_commits) : 0) || null,
          total_errors: (r.total_errors !== null && r.total_errors !== undefined ? Number(r.total_errors) : 0) || null,
        });
      })(),
    }));
  } catch (err) {
    // Failed, never empty: the page must not say there are no events.
    logError('events: cowork and code', err);
    throw err;
  }
}

/**
 * Source badge for EVERY audit row: where the row actually came from, read
 * from its own `source` column: the app stamps the door each row arrived
 * through, so the display reads the stamp and never assumes it from the
 * surface (Compliance-synced chat connectors, for example, are not OTel).
 * The OTel receivers write 'otel', the Compliance API sync writes
 * 'compliance', the OpenAI sync writes 'chatgpt_chat', 'chatgpt_work' or
 * 'codex', the retired local agent (and older seeds) wrote 'agent'.
 * Anything unrecognised renders as the agent badge, never as one of the two
 * live capture paths.
 */
function sourceBadge(source: string | null | undefined): 'compliance' | 'otel' | 'local-agent' | OpenAiSource {
  if (source === 'compliance') return 'compliance';
  if (source === 'otel') return 'otel';
  if (isOpenAiSource(source)) return source;
  return 'local-agent';
}

/**
 * Get skill and MCP connector invocations projected into audit event shape.
 * These live in cowork_skill_invocations / cowork_mcp_invocations — separate from cowork_messages.
 */
async function getSkillConnectorEventsForAudit(filters: {
  userId?: string;
  department?: string;
  dateFrom?: number;
  dateTo?: number;
  limit?: number;
  search?: string;
  flaggedOnly?: boolean;
  surface?: string;
  /** Filter on the rows' own `source` column — 'compliance' rows came from
   *  Anthropic's Compliance API chat sync, 'openai' rows from OpenAI's Compliance API,
   *  everything else from OTel. */
  source?: 'compliance' | 'otel' | 'openai';
  product?: ProductId;
}): Promise<Array<{
  id: string;
  user_id: string;
  department: string | null;
  event_type: string;
  surface: string;
  content_preview: string | null;
  metadata: string | null;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  session_id: string;
  _source: string;
}>> {
  if (filters.flaggedOnly) return [];
  try {
    const client = await getTypedClient();
    const limit = filters.limit || 200;
    const results: Awaited<ReturnType<typeof getSkillConnectorEventsForAudit>> = [];

    // — Skills ————————————————————————————————————————————————————————
    const skillConds: SQL[] = [];
    if (filters.userId) skillConds.push(sql`csi.user_id = ${filters.userId}`);
    if (filters.department) skillConds.push(sql`csi.user_id IN (${departmentMembersSql(filters.department)})`);
    if (filters.dateFrom) skillConds.push(sql`csi.occurred_at >= ${filters.dateFrom}`);
    if (filters.dateTo) skillConds.push(sql`csi.occurred_at <= ${filters.dateTo}`);
    if (filters.search) skillConds.push(sql`(csi.skill_name ${likeKeyword()} ${`%${filters.search}%`} OR ${personMatches(`%${filters.search}%`)})`);
    if (filters.surface) skillConds.push(sql`csi.surface = ${filters.surface}`);
    if (filters.source === 'compliance') skillConds.push(sql`csi.source = 'compliance'`);
    if (filters.source === 'otel') skillConds.push(sql`csi.source = 'otel'`);
    if (filters.source === 'openai') skillConds.push(sql.raw(vendorClause('openai', 'csi.')));
    if (filters.product) skillConds.push(sql.raw(productClause(filters.product, 'csi.')));
    const skillWhere = skillConds.length ? sql`WHERE ${sql.join(skillConds, sql` AND `)}` : sql``;

    const skillRows = await rawAll<{
      id: string; user_id: string; session_id: string; skill_name: string;
      invocation_type: string; source: string; surface: string; occurred_at: number;
      user_display_name: string | null; user_department: string | null;
    }>(client, sql`
      SELECT csi.id, csi.user_id, csi.session_id, csi.skill_name, csi.invocation_type, csi.source, csi.surface, csi.occurred_at,
             COALESCE(au.display_name, u.display_name) AS user_display_name,
             COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) AS user_department
       FROM cowork_skill_invocations csi
       LEFT JOIN users u ON csi.user_id = u.id
       ${loginJoinSql(sql`csi.user_id`)}
       ${skillWhere}
       ORDER BY csi.occurred_at DESC, csi.id COLLATE "C" DESC LIMIT ${limit}
    `);

    for (const r of skillRows) {
      results.push({
        id: r.id,
        user_id: r.user_display_name || r.user_id || 'unknown',
        department: r.user_department ?? null,
        event_type: 'cowork_skill_event',
        surface: r.surface,
        content_preview: r.skill_name,
        metadata: JSON.stringify({ skill_name: r.skill_name, invocation_type: r.invocation_type, session_id: r.session_id }),
        flagged: 0,
        flag_reason: null,
        occurred_at: r.occurred_at,
        ingested_at: r.occurred_at,
        session_id: r.session_id || '',
        _source: sourceBadge(r.source),
      });
    }

    // — MCP connectors ————————————————————————————————————————————————
    const mcpConds: SQL[] = [sql`cmi.mcp_server NOT IN ('workspace', 'cowork', 'Claude_in_Chrome')`];
    if (filters.userId) mcpConds.push(sql`cmi.user_id = ${filters.userId}`);
    if (filters.department) mcpConds.push(sql`cmi.user_id IN (${departmentMembersSql(filters.department)})`);
    if (filters.dateFrom) mcpConds.push(sql`cmi.occurred_at >= ${filters.dateFrom}`);
    if (filters.dateTo) mcpConds.push(sql`cmi.occurred_at <= ${filters.dateTo}`);
    if (filters.search) {
      const like = `%${filters.search}%`;
      const kw = likeKeyword();
      mcpConds.push(sql`(cmi.mcp_server ${kw} ${like} OR cmi.mcp_tool ${kw} ${like} OR ${personMatches(like)})`);
    }
    if (filters.surface) mcpConds.push(sql`cmi.surface = ${filters.surface}`);
    if (filters.source === 'compliance') mcpConds.push(sql`cmi.source = 'compliance'`);
    if (filters.source === 'otel') mcpConds.push(sql`cmi.source = 'otel'`);
    if (filters.source === 'openai') mcpConds.push(sql.raw(vendorClause('openai', 'cmi.')));
    if (filters.product) mcpConds.push(sql.raw(productClause(filters.product, 'cmi.')));
    const mcpWhere = sql`WHERE ${sql.join(mcpConds, sql` AND `)}`;

    const mcpRows = await rawAll<{
      id: string; user_id: string; session_id: string; mcp_server: string; mcp_tool: string;
      success: number; source: string; surface: string; occurred_at: number;
      user_display_name: string | null; user_department: string | null;
    }>(client, sql`
      SELECT cmi.id, cmi.user_id, cmi.session_id, cmi.mcp_server, cmi.mcp_tool, cmi.success, cmi.source, cmi.surface, cmi.occurred_at,
             COALESCE(au.display_name, u.display_name) AS user_display_name,
             COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) AS user_department
       FROM cowork_mcp_invocations cmi
       LEFT JOIN users u ON cmi.user_id = u.id
       ${loginJoinSql(sql`cmi.user_id`)}
       ${mcpWhere}
       ORDER BY cmi.occurred_at DESC, cmi.id COLLATE "C" DESC LIMIT ${limit}
    `);

    for (const r of mcpRows) {
      results.push({
        id: r.id,
        user_id: r.user_display_name || r.user_id || 'unknown',
        department: r.user_department ?? null,
        event_type: 'cowork_mcp_event',
        surface: r.surface,
        content_preview: `${r.mcp_server}: ${r.mcp_tool}`,
        metadata: JSON.stringify({ mcp_server: r.mcp_server, mcp_tool: r.mcp_tool, success: Boolean(r.success), session_id: r.session_id }),
        flagged: 0,
        flag_reason: null,
        occurred_at: r.occurred_at,
        ingested_at: r.occurred_at,
        session_id: r.session_id || '',
        _source: sourceBadge(r.source),
      });
    }

    return results;
  } catch (err) {
    // Failed, never empty: the page must not say there are no events.
    logError('events: skills and connectors', err);
    throw err;
  }
}

/**
 * Get Claude Chat prompts (cowork_messages, surface 'chat') projected into
 * audit event shape.
 */
async function getChatEventsForAudit(filters: {
  userId?: string;
  department?: string;
  flaggedOnly?: boolean;
  dateFrom?: number;
  dateTo?: number;
  limit?: number;
  offset?: number;
  search?: string;
  source?: 'agent' | 'compliance';
}): Promise<Array<{
  id: string;
  user_id: string;
  department: string | null;
  event_type: string;
  surface: string;
  content_preview: string | null;
  metadata: string | null;
  flagged: number;
  flag_reason: string | null;
  occurred_at: number;
  ingested_at: number;
  session_id: string;
  _source: string;
}>> {
  try {
    const client = await getTypedClient();
    const conditions: SQL[] = [sql`cm.surface = 'chat'`, sql`cm.message_type = 'cowork_user_message'`];

    if (filters.userId) conditions.push(sql`cm.user_id = ${filters.userId}`);
    if (filters.department) conditions.push(sql`cm.user_id IN (${departmentMembersSql(filters.department)})`);
    if (filters.flaggedOnly) conditions.push(sql`cm.flagged = 1`);
    if (filters.dateFrom) conditions.push(sql`cm.occurred_at >= ${filters.dateFrom}`);
    if (filters.dateTo) conditions.push(sql`cm.occurred_at <= ${filters.dateTo}`);
    // Provenance filter: explicit `source` column (CT9) — written by each
    // ingest path, not inferred from agent_id (which mislabelled synthetic
    // seed rows with a NULL agent_id as Compliance API).
    if (filters.source) conditions.push(sql`cm.source = ${filters.source}`);
    if (filters.search) {
      if (UUID_RE.test(filters.search)) {
        conditions.push(sql`cm.id = ${filters.search}`);
      } else {
        const like = `%${filters.search}%`;
        const kw = likeKeyword();
        conditions.push(sql`(cm.content_full ${kw} ${like} OR cm.user_id ${kw} ${like} OR ${personMatches(like)})`);
      }
    }

    const where = sql`WHERE ${sql.join(conditions, sql` AND `)}`;
    const limit = filters.limit || 100;
    const offset = filters.offset || 0;

    const rows = await rawAll<ChatEventRow & { user_display_name: string | null; user_department: string | null }>(client, sql`
       SELECT cm.id, cm.session_id, cm.user_id, cm.content_full, cm.content_preview, cm.flagged, cm.flag_reason, cm.pii_verdict_reason,
              cm.occurred_at, cm.ingested_at, cm.source,
              COALESCE(au.display_name, u.display_name) as user_display_name,
              COALESCE(NULLIF(au.department, ''), NULLIF(u.department, '')) as user_department
       FROM cowork_messages cm
       LEFT JOIN users u ON cm.user_id = u.id
       ${loginJoinSql(sql`cm.user_id`)}
       ${where}
       ORDER BY cm.occurred_at DESC, cm.id COLLATE "C" DESC LIMIT ${limit} OFFSET ${offset}
    `);

    return rows.map(r => {
      // A retention-stripped prompt keeps only the marker in content_preview.
      const text = r.content_full ?? r.content_preview ?? '';
      return {
        id: r.id,
        user_id: r.user_display_name || r.user_id || 'unknown',
        department: r.user_department ?? null,
        event_type: 'chat_prompt',
        surface: 'chat',
        content_preview: text.length > 120 ? text.slice(0, 120) + '...' : text,
        metadata: JSON.stringify({ conversation_id: r.session_id, prompt_length: text.length }),
        flagged: r.flagged,
        flag_reason: r.flag_reason,
        pii_verdict_reason: r.pii_verdict_reason ?? null,
        occurred_at: r.occurred_at,
        ingested_at: r.ingested_at,
        session_id: r.session_id || '',
        _source: sourceBadge(r.source),
      };
    });
  } catch (err) {
    // Failed, never empty: the page must not say there are no events.
    logError('events: chat', err);
    throw err;
  }
}

// Rows whose content is only the name of a skill or connector. Every other row's content is what a
// person typed or what came back, so a new kind of row is withheld until it is listed here.
const NAME_ONLY_EVENTS = new Set(['cowork_skill_event', 'cowork_mcp_event']);
function isPromptRow(row: { event_type?: unknown }): boolean {
  return !NAME_ONLY_EVENTS.has(typeof row.event_type === 'string' ? row.event_type : '');
}

/** Audit rows with prompt text taken out, for a role with prompt text switched off. */
function withholdPromptRows(rows: unknown): unknown {
  const strip = (r: unknown) => {
    if (!r || typeof r !== 'object' || !isPromptRow(r as { event_type?: unknown })) return r;
    return { ...(r as object), content_preview: null, pii_verdict_reason: null, text_withheld: true };
  };
  return Array.isArray(rows) ? rows.map(strip) : strip(rows);
}

// Disable Next.js route caching — all API routes read live data from the database
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    return await readEvents(request);
  } catch (err) {
    return errorResponse('events', err, { message: "Couldn't load the Audit Log." });
  }
}

async function readEvents(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    await logAccess({ actorId: 'unauthenticated', actorEmail: 'unknown', actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'events', action: 'READ', outcome: 'denied' });
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // The Audit Log shows people's prompt text: admin and manager only, and only
  // while their role has the Audit Log switched on.
  if (!grantPage(session, ['audit']) || !canAccessAuditLog(session.role)) {
    await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'events', action: 'READ', outcome: 'denied' });
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  // A manager sees their own department only, so one with no department sees nothing.
  if (lacksDepartment(session)) {
    await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'events', action: 'READ', outcome: 'denied', detail: 'no_department' });
    return noDepartmentResponse();
  }
  await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'events', action: 'READ', outcome: 'success', detail: request.nextUrl.search || undefined });
  const params = request.nextUrl.searchParams;

  // A role with prompt text switched off sees every row with the text taken
  // out. Its search matches ids only: matching on content would reveal text a
  // word at a time.
  const showText = canSeePromptText(session);
  const out = (rows: unknown) => NextResponse.json(showText ? rows : withholdPromptRows(rows));

  const id = params.get('id');
  if (id) {
    const event = await getComplianceEventById(id);
    // A manager opens their own department's only: any other is as if it weren't there.
    if (!event || (session.role !== 'admin' && event.department !== session.department)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return out(event);
  }

  const source = params.get('source'); // 'otel' | 'compliance' | 'openai', or an older value below
  const surface = params.get('surface') || undefined;
  const userId = params.get('userId') || undefined;
  // Admins see all departments; a manager is locked to their own department
  const department = session.role === 'admin'
    ? (params.get('department') || undefined)
    : session.department!;
  const flaggedOnly = params.get('flagged') === 'true';
  const dateFrom = params.get('dateFrom') ? parseInt(params.get('dateFrom')!) : undefined;
  const dateTo = params.get('dateTo') ? parseInt(params.get('dateTo')!) : undefined;
  const rawSearch = params.get('search') || undefined;
  const search = rawSearch && (showText || UUID_RE.test(rawSearch)) ? rawSearch : undefined;
  const limit = parseInt(params.get('limit') || '100');
  const offset = parseInt(params.get('offset') || '0');
  // Rows each source is read up to when several are merged into one page.
  const take = offset + limit;

  // The page's filters: a product (Claude Chat ... Codex) and how the rows
  // arrived (OpenTelemetry, Anthropic's Compliance API or OpenAI's Compliance API).
  const productParam = params.get('product');
  const product = isProductId(productParam) ? productParam : (isOpenAiSource(source) ? source : undefined);
  const arrival = source === 'otel' || source === 'compliance' || source === 'openai' ? source : undefined;
  // The app within Claude Cowork and apps: Cowork alone, Claude in Office,
  // Claude in Google, or one app. Prompts only: skill and connector events
  // carry no app.
  const app = params.get('app') || undefined;
  if (app && !AUDIT_APPS.has(app)) return NextResponse.json({ error: 'Unknown app' }, { status: 400 });
  if (app) {
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit, offset, surface: 'cowork', source: arrival, product, app });
    return out(messages);
  }
  if (product || arrival) {
    const parts = [];
    // Claude Chat prompts (surface 'chat') come from getChatEventsForAudit; none arrive through OpenTelemetry or OpenAI.
    if (product !== 'claude_chat') parts.push(getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, source: arrival, product }));
    if ((!product || product === 'claude_chat') && (!arrival || arrival === 'compliance')) {
      parts.push(getChatEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, source: arrival }));
    }
    parts.push(getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, source: arrival, product }));
    const merged = (await Promise.all(parts)).flat()
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (source === 'agent') {
    // Local agent: cowork_messages with source='agent' + legacy-agent chat events (agent_id stamped)
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, source: 'agent' });
    const chatEvents = await getChatEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, source: 'agent' });
    const merged = [...messages, ...chatEvents]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (source === 'cowork') {
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, surface: 'cowork' });
    const skillsConnectors = await getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take });
    const merged = [...messages, ...skillsConnectors]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (source === 'code') {
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, surface: 'code' });
    const skillsConnectors = await getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, surface: 'code' });
    const merged = [...messages, ...skillsConnectors]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (source === 'chat') {
    const events = await getChatEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit, offset });
    return out(events);
  }

  // Default: merge compliance + cowork + chat events, sorted by time
  if (surface === 'cowork') {
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, surface: 'cowork' });
    const skillsConnectors = await getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, surface: 'cowork' });
    const merged = [...messages, ...skillsConnectors]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (surface === 'code') {
    const messages = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0, surface: 'code' });
    const skillsConnectors = await getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, surface: 'code' });
    const merged = [...messages, ...skillsConnectors]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  if (surface === 'chat') {
    const events = await getChatEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit, offset });
    return out(events);
  }

  // Merged with the other sources when no surface is chosen: each source is read up to the end of
  // the page and the merge is cut to it, so later pages neither skip nor repeat rows.
  const complianceEvents = await getComplianceEvents({ surface, userId, department, flaggedOnly, dateFrom, dateTo, search, limit: surface ? limit : take, offset: surface ? offset : 0 });

  // Also include cowork + chat + skill/connector events when showing all surfaces
  if (!surface) {
    const coworkEvents = await getCoworkEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0 });
    const chatEvents = await getChatEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take, offset: 0 });
    const skillsConnectors = await getSkillConnectorEventsForAudit({ userId, department, flaggedOnly, dateFrom, dateTo, search, limit: take });
    const merged = [...complianceEvents, ...coworkEvents, ...chatEvents, ...skillsConnectors]
      .sort(newestFirst)
      .slice(offset, offset + limit);
    return out(merged);
  }

  return out(complianceEvents);
}
