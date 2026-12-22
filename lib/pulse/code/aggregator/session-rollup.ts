// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Stage 1: one code_session_stats row per session, recomputed when the session has new activity.
import { and, eq, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getConfigValue } from '@/lib/config';
import { activeSecondsFromTimestamps } from '@/lib/pulse/session-active-time';
import { rawAll } from '@/lib/db/raw';

// ─── Repo derivation ─────────────────────────────────────────────────────────

/**
 * Normalise a working directory to a repo identity.
 * "C:\Users\alex\code\my-app" → "my-app"; "/home/alex/work/api" → "api".
 * Desktop-container paths "/sessions/<name>" use the session name.
 */
export function deriveRepo(cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const normalised = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalised) return null;
  const segments = normalised.split('/').filter(Boolean);
  if (segments.length === 0) return null;
  return segments[segments.length - 1];
}

// ─── Stage 1: per-session rollup ─────────────────────────────────────────────

export async function rollupCodeSessionStats(): Promise<number> {
  const client = await getTypedClient();

  const lastRunIso = await getConfigValue('codeAggregatorLastRun');
  const since = lastRunIso ? Math.floor(new Date(lastRunIso).getTime() / 1000) : 0;

  // Sessions with new assistant metadata, new code user messages or new Codex
  // actions. A UNION of differently-shaped tables — kept as raw SQL (Rule 2).
  const dirty = await rawAll<{ session_id: string }>(client, sql`
     SELECT session_id FROM code_assistant_meta WHERE ingested_at >= ${since}
     UNION
     SELECT session_id FROM cowork_messages
     WHERE surface = 'code' AND message_type = 'code_user_message' AND ingested_at >= ${since}
     UNION
     SELECT session_id FROM codex_actions WHERE ingested_at >= ${since}
  `);

  const cam = schema.codeAssistantMeta;
  const cm = schema.coworkMessages;
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;
  const css = schema.codeSessionStats;

  const now = Math.floor(Date.now() / 1000);
  let updated = 0;

  for (const { session_id } of dirty) {
    // Assistant side: ONE read of the session's model-call rows, summed here
    // (totals, latest working folder, per-model totals and timestamps). A
    // long-lived session has tens of thousands of rows and is recomputed every
    // hour while it is active, so one pass matters. Per-call counts are small
    // integers, so plain JS sums are exact.
    const camRows = await client
      .select({
        model: cam.model,
        tool_use_count: cam.tool_use_count,
        error_count: cam.error_count,
        commit_count: cam.commit_count,
        input_tokens: cam.input_tokens,
        output_tokens: cam.output_tokens,
        cache_creation_tokens: cam.cache_creation_tokens,
        cache_read_tokens: cam.cache_read_tokens,
        occurred_at: cam.occurred_at,
        user_id: cam.user_id,
        cwd: cam.cwd,
        git_branch: cam.git_branch,
      })
      .from(cam)
      .where(eq(cam.session_id, session_id));

    let turns = 0, tools = 0, errorsCount = 0, commits = 0, inp = 0, outp = 0, cw = 0, cr = 0;
    let metaFirstAt: number | null = null;
    let metaLastAt: number | null = null;
    let lastCtx: { user_id: string | null; cwd: string | null; git_branch: string | null } | undefined;
    let lastCtxAt = -Infinity;
    const modelsJson: Record<string, { input: number; output: number; cache_creation: number; cache_read: number }> = {};
    const camTimestamps: number[] = [];
    for (const r of camRows) {
      const at = Number(r.occurred_at);
      const rIn = Number(r.input_tokens ?? 0);
      const rOut = Number(r.output_tokens ?? 0);
      const rCw = Number(r.cache_creation_tokens ?? 0);
      const rCr = Number(r.cache_read_tokens ?? 0);
      tools += Number(r.tool_use_count ?? 0);
      errorsCount += Number(r.error_count ?? 0);
      commits += Number(r.commit_count ?? 0);
      inp += rIn; outp += rOut; cw += rCw; cr += rCr;
      camTimestamps.push(at);
      if (metaFirstAt === null || at < metaFirstAt) metaFirstAt = at;
      if (metaLastAt === null || at > metaLastAt) metaLastAt = at;
      if (r.model) {
        turns++;
        const m = (modelsJson[r.model] ??= { input: 0, output: 0, cache_creation: 0, cache_read: 0 });
        m.input += rIn; m.output += rOut; m.cache_creation += rCw; m.cache_read += rCr;
      }
      // Latest row that recorded a working directory (>= keeps the later row on a tie).
      if (r.cwd && at >= lastCtxAt) {
        lastCtxAt = at;
        lastCtx = { user_id: r.user_id, cwd: r.cwd, git_branch: r.git_branch };
      }
    }

    // User side: one read of the session's prompt rows (was a summary query
    // plus a second read of the same rows for their timestamps).
    const userRows = await client
      .select({ occurred_at: cm.occurred_at, user_id: cm.user_id })
      .from(cm)
      .where(and(eq(cm.session_id, session_id), eq(cm.surface, 'code'), eq(cm.message_type, 'code_user_message')));
    const userMsgs = userRows.length;
    let userFirstAt: number | null = null;
    let userLastAt: number | null = null;
    let userSideUserId: string | null = null;
    const userTimestamps: number[] = [];
    for (const r of userRows) {
      const at = Number(r.occurred_at);
      userTimestamps.push(at);
      if (userFirstAt === null || at < userFirstAt) userFirstAt = at;
      if (userLastAt === null || at > userLastAt) userLastAt = at;
      // Same pick as the old MAX(user_id): the highest id in the session.
      if (r.user_id && (userSideUserId === null || r.user_id > userSideUserId)) userSideUserId = r.user_id;
    }

    const skillRows = await client
      .select({ skill_name: csi.skill_name, invocation_type: csi.invocation_type })
      .from(csi)
      .where(eq(csi.session_id, session_id));

    const mcpRows = await client
      .selectDistinct({ mcp_server: cmi.mcp_server })
      .from(cmi)
      .where(eq(cmi.session_id, session_id));

    // A Codex session's actions (codex_actions) mark when it was working,
    // as Claude Code's assistant rows do. Their counts stay out of this row:
    // per-product figures read them apart (code_metrics_vendor).
    const codexActionTs = session_id.startsWith('codex:')
      ? (await client.select({ occurred_at: schema.codexActions.occurred_at })
          .from(schema.codexActions).where(eq(schema.codexActions.session_id, session_id)))
          .map(r => Number(r.occurred_at))
      : [];
    const firstAt = Math.min(metaFirstAt ?? Infinity, userFirstAt ?? Infinity, ...codexActionTs);
    const lastAt = Math.max(metaLastAt ?? 0, userLastAt ?? 0, ...codexActionTs);
    if (!isFinite(firstAt) || lastAt === 0) continue; // nothing real to roll up

    // Gap-based active time — raw event timestamps from
    // both the assistant side (code_assistant_meta) and the user side
    // (code_user_message rows), mirroring lib/pulse/cowork/session-aggregator.ts's
    // per-session raw-timestamp style. See lib/pulse/session-active-time.ts.
    const activeSecs = activeSecondsFromTimestamps([
      ...camTimestamps,
      ...userTimestamps,
      ...codexActionTs,
    ]);

    const values = {
      user_id: lastCtx?.user_id ?? userSideUserId ?? null,
      repo: deriveRepo(lastCtx?.cwd),
      git_branch: lastCtx?.git_branch || null,
      first_at: firstAt,
      last_at: lastAt,
      user_msg_count: userMsgs,
      assistant_turns: turns,
      tool_use_count: tools,
      error_count: errorsCount,
      commit_count: commits,
      input_tokens: inp,
      output_tokens: outp,
      cache_creation_tokens: cw,
      cache_read_tokens: cr,
      models_json: JSON.stringify(modelsJson),
      skills_json: JSON.stringify(skillRows.map(s => ({ name: s.skill_name, invocation_type: s.invocation_type }))),
      mcp_json: JSON.stringify(mcpRows.map(m => m.mcp_server)),
      computed_at: now,
      active_secs: activeSecs,
    };

    await client
      .insert(css)
      .values({ session_id, ...values })
      .onConflictDoUpdate({ target: css.session_id, set: values });
    updated++;
  }

  return updated;
}
