// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Follows the
// standard pattern: getTypedClient() + schema.<table> for
// straightforward selects/aggregates (bigint columns like created_at/
// updated_at get decoded to `number` automatically via the query builder's
// schema-aware codec), and rawAll() (lib/db/raw.ts)
// for the usage reads.
// The usage figures (daily counts, top users, totals) are raw reads over one
// per-entry source chosen by entry type, the same uses the Board list counts.
// Every raw-SQL COUNT/AVG aggregate is
// Number()-coerced (bigint/numeric come back as STRINGS on
// Postgres).
//
// NOTE: the GET handler spreads `...entry` (all columns, including
// author_user_id) into the response alongside the server-computed
// `is_author` flag.
import { entryProducts } from '@/lib/library/products';
import { boardUses } from '@/lib/library/visible-uses';
import { NextRequest, NextResponse } from 'next/server';
import { confirmedPersonDepartment } from '@/lib/auth/person-department';
import { isUseCaseLink, normaliseSourceUrl, SOURCE_URL_ERROR } from '@/lib/library/source-url';
import { isEntryAuthor } from '@/lib/library/author';
import { and, eq, sql } from 'drizzle-orm';
import { notBoardHiddenConnector } from '@/lib/library/built-in-connectors';
import { canAccessOrgOverview, canAccessPulseAdmin, getAdminSession } from '@/lib/auth/admin-auth';
import { rawAll } from '@/lib/db/raw';
import { grantPage, navForbidden, sessionCan } from '@/lib/auth/nav-access';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getAllConfig } from '@/lib/config';
import { findWorkflowsUsingSignal } from '@/lib/usecases/impact';
import { deleteLibraryEntry } from '@/lib/library/delete-entry';
import { logAccess } from '@/lib/audit/log';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getAdminSession(req);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const navDenied = navForbidden(session, ['library']);
  if (navDenied) return navDenied;

  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const client = await getTypedClient();
  const userId = session.userId ?? '';
  const now = Math.floor(Date.now() / 1000);
  const weekAgo = now - 7 * 86400;

  const e = schema.skillLibraryEntries;
  const u = schema.users;
  // ChatGPT and Codex hidden (the OpenAI panel): Claude's uses only.
  const uses = await boardUses();
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;

  const entryRows = await client
    .select({
      id: e.id,
      name: e.name,
      type: e.type,
      surface: e.surface,
      description: e.description,
      author_user_id: e.author_user_id,
      is_published: e.is_published,
      install_guide: e.install_guide,
      source_url: e.source_url,
      department: e.department,
      created_at: e.created_at,
      updated_at: e.updated_at,
      source: e.source,
      author_name: u.display_name,
    })
    .from(e)
    .leftJoin(u, eq(u.id, e.author_user_id))
    .where(eq(e.id, id));
  const entry = entryRows[0];

  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Department visibility: an unclaimed entry always stays visible; a
  // claimed entry is visible if org-wide (null), matches the caller's own
  // department, or the caller has an org-overview role. Anything else 404s
  // — indistinguishable from "doesn't exist", not a 403.
  const seesEverything = canAccessOrgOverview(session.role);
  // "The caller's department" is the union of
  // session.department (admin_users) and the users-table department for
  // this userId — matches the browse route's callerDepts (an entry
  // restricted to either one is visible to that caller).
  const usersTableDept = await confirmedPersonDepartment(userId);
  // Dedupe: the common case is both sources
  // agreeing, which without this would produce a redundant
  // `callerDepts.includes(...)` check against duplicate identical values.
  const callerDepts = [...new Set([session.department, usersTableDept].filter((d): d is string => Boolean(d)))];
  if (entry.is_published === 1 && entry.department !== null && !callerDepts.includes(entry.department) && !seesEverything) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const name = entry.name;

  // Workflow Impact package: additive, null when Use Cases is off
  // so the "Powers these workflows" card can hide entirely rather than show
  // an always-empty list on instances that never turned the feature on.
  const config = await getAllConfig();
  // Use cases are named only to someone who has the Use Cases page.
  const seesUseCases = config.useCasesEnabled === true && sessionCan(session, 'usecases.overview');
  // Uses are deleted after the retention period, so a shorter one is as far back as the card can look.
  const workflowDays = Math.min(91, ...[config.retentionCoworkDays, config.retentionCodeDays, config.retentionChatDays].map(d => Math.max(7, Number(d) || 90)));
  const usedInWorkflows = seesUseCases
    ? await findWorkflowsUsingSignal(entry.type === 'connector' ? 'connector' : 'skill', name, now)
    : null;

  // Codified skill (Turn this into a skill): the use case whose draft owns this
  // Board row. Additive; null for every ordinary entry. The card uses it to
  // offer the zip download in place of the copy-the-guide Install action.
  const t = schema.useCaseSkillDrafts;
  const codRows = await client
    .select({ use_case_id: t.use_case_id, title: schema.useCases.title })
    .from(t)
    .innerJoin(schema.useCases, eq(schema.useCases.id, t.use_case_id))
    .where(eq(t.library_entry_id, id))
    .limit(1);
  const named = sessionCan(session, 'usecases.overview');
  const codified = codRows[0] ? { useCaseId: named ? codRows[0].use_case_id : null, useCaseTitle: named ? codRows[0].title : null } : null;

  const voteCountRows = await client
    .select({ cnt: sql<number | string>`COUNT(*)` })
    .from(schema.skillLibraryVotes)
    .where(eq(schema.skillLibraryVotes.entry_id, id));
  const voteCount = Number(voteCountRows[0]?.cnt ?? 0);

  const userVotedRows = await client
    .select({ id: schema.skillLibraryVotes.id })
    .from(schema.skillLibraryVotes)
    .where(and(eq(schema.skillLibraryVotes.entry_id, id), eq(schema.skillLibraryVotes.voter_user_id, userId)));
  const userVoted = userVotedRows.length > 0;

  // This entry's uses, counted as the Board list counts them: a connector from
  // its connector (MCP) uses, leaving out Claude's own servers; a skill from its
  // skill uses. `uses` already leaves out ChatGPT and Codex while they are hidden.
  const isConnector = entry.type === 'connector';
  const entryUses = isConnector
    ? sql`(SELECT user_id, occurred_at FROM ${uses.connectors}
           WHERE mcp_server = ${name} AND ${notBoardHiddenConnector(sql.raw('mcp_server'))}) AS entry_uses`
    : sql`(SELECT user_id, occurred_at FROM ${uses.skills} WHERE skill_name = ${name}) AS entry_uses`;

  // Per-day invocation counts for last 7 days (AT TIME ZONE 'UTC'
  // is required since to_char formats in the Postgres SESSION timezone).
  const dayExpr = sql`to_char(to_timestamp(occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;
  const dailyRowsRaw = await rawAll<{ day: string; cnt: number | string }>(client, sql`
    SELECT ${dayExpr} AS day, COUNT(*) AS cnt
    FROM ${entryUses}
    WHERE occurred_at >= ${weekAgo}
    GROUP BY ${dayExpr}
    ORDER BY day ASC
  `);
  const dailyRows = dailyRowsRaw.map(r => ({ day: r.day, cnt: Number(r.cnt) }));

  // Top users
  const topUsersRaw = await rawAll<{ user_id: string; display_name: string | null; cnt: number | string }>(client, sql`
    SELECT entry_uses.user_id, users.display_name, COUNT(*) AS cnt
    FROM ${entryUses}
    LEFT JOIN users ON users.id = entry_uses.user_id
    GROUP BY entry_uses.user_id, users.display_name
    ORDER BY cnt DESC
    LIMIT 10
  `);
  const topUsers = topUsersRaw.map(r => ({ ...r, cnt: Number(r.cnt) }));

  const prevWeekAgo = weekAgo - 7 * 86400;
  const countRows = await rawAll<{ first_at: number | string | null; total: number | string; people: number | string; week: number | string; prev_week: number | string }>(client, sql`
    SELECT COUNT(*) AS total, MIN(occurred_at) AS first_at,
           COUNT(DISTINCT user_id) AS people,
           COUNT(*) FILTER (WHERE occurred_at >= ${weekAgo}) AS week,
           COUNT(*) FILTER (WHERE occurred_at >= ${prevWeekAgo} AND occurred_at < ${weekAgo}) AS prev_week
    FROM ${entryUses}
  `);
  const totalInvocations = Number(countRows[0]?.total ?? 0);
  const distinctUsers = Number(countRows[0]?.people ?? 0);
  const weekCount = Number(countRows[0]?.week ?? 0);
  const prevWeekCount = Number(countRows[0]?.prev_week ?? 0);

  // Agent-chained or typed: recorded for skill uses only, so not measured
  // (null) for a connector.
  let agentPct: number | null = null;
  if (!isConnector) {
    const agentRows = await client
      .select({ cnt: sql<number | string>`COUNT(*)` })
      .from(csi)
      .where(and(eq(csi.skill_name, name), eq(csi.invocation_type, 'agent_chained'), uses.claudeOnly));
    const agentChained = Number(agentRows[0]?.cnt ?? 0);
    agentPct = totalInvocations > 0 ? Math.round((agentChained / totalInvocations) * 100) : 0;
  }

  // OTel connector reliability — only for connector-type entries (mcp_server match)
  const reliabilityRows = await client
    .select({
      success_rate: sql<number | string | null>`AVG(CASE WHEN ${cmi.success} = 1 THEN 1.0 ELSE 0.0 END)`,
      avg_duration_ms: sql<number | string | null>`AVG(${cmi.duration_ms})`,
      sample_size: sql<number | string>`COUNT(*)`,
    })
    .from(cmi)
    .where(and(eq(cmi.mcp_server, name), eq(cmi.source, 'otel')));
  const reliabilityRow = reliabilityRows[0];
  const sampleSize = Number(reliabilityRow?.sample_size ?? 0);

  const reliability = reliabilityRow && sampleSize > 0
    ? {
        success_rate: reliabilityRow.success_rate !== null
          ? Math.round(Number(reliabilityRow.success_rate) * 1000) / 10 // to 1 dp %
          : null,
        avg_duration_ms: reliabilityRow.avg_duration_ms !== null
          ? Math.round(Number(reliabilityRow.avg_duration_ms))
          : null,
        sample_size: sampleSize,
      }
    : undefined;

  // Which products it is used in (Claude, ChatGPT, Codex).
  const products = (await entryProducts([{ name, type: entry.type }], uses.shown)).get(name) ?? [];

  return NextResponse.json({
    ...entry,
    source_url: named || !isUseCaseLink(entry.source_url) ? entry.source_url : null,
    products,
    is_author: await isEntryAuthor(session, entry.author_user_id),
    stats: {
      total_invocations: totalInvocations,
      week_count: weekCount,
      prev_week_count: prevWeekCount,
      trend_pct: prevWeekCount > 0
        ? Math.round(((weekCount - prevWeekCount) / prevWeekCount) * 100)
        : weekCount > 0 ? 100 : 0,
      distinct_users: distinctUsers,
      // The earliest use still held (older ones are deleted after the retention window).
      uses_since: countRows[0]?.first_at == null ? null : Number(countRows[0].first_at),
      vote_count: voteCount,
      user_voted: userVoted,
      agent_chained_pct: agentPct,
    },
    daily_counts: dailyRows,
    top_users: topUsers,
    usedInWorkflows,
    workflowDays,
    codified,
    ...(reliability !== undefined ? { reliability } : {}),
  });
}

/**
 * Delete a Board entry: admins and managers only, any
 * entry. A codified skill is also un-codified (rule entry removed, draft reset
 * to not-yet-downloaded) by deleteLibraryEntry. Every outcome is audited.
 */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getAdminSession(req);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const audit = (outcome: 'success' | 'denied' | 'failure', detail: string) =>
    logAccess({ actorId: session.userId ?? '', actorEmail: session.email ?? '', resource: 'library', action: 'DELETE', outcome, detail });

  if ((!grantPage(session, ['library']) || !canAccessPulseAdmin(session.role))) {
    await audit('denied', `${idStr}: role ${session.role ?? 'none'}`);
    return NextResponse.json({ error: 'Only an admin or manager can delete a Board entry' }, { status: 403 });
  }
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Invalid id' }, { status: 400 });

  try {
    const deleted = await deleteLibraryEntry(id);
    if (!deleted) { await audit('denied', `${id}: not found`); return NextResponse.json({ error: 'Not found' }, { status: 404 }); }
    await audit('success', `${id}: ${deleted.name}${deleted.codified ? ` (codified skill, use case ${deleted.codified.useCaseId} reset)` : ''}`);
    return NextResponse.json({ ok: true, ...deleted });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Library] delete failed for ${id}:`, message);
    await audit('failure', `${id}: ${message.slice(0, 500)}`);
    return NextResponse.json({ error: 'delete_failed' }, { status: 500 });
  }
}

interface EntryUpdate {
  description?: string | null;
  install_guide?: string | null;
  source_url?: string | null;
  department?: string | null;
  updated_at: number;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getAdminSession(req);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const navDenied = navForbidden(session, ['library']);
  if (navDenied) return navDenied;

  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isInteger(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const client = await getTypedClient();
  const e = schema.skillLibraryEntries;

  const entryRows = await client
    .select({ id: e.id, author_user_id: e.author_user_id, source_url: e.source_url })
    .from(e)
    .where(eq(e.id, id));
  const entry = entryRows[0];

  if (!entry) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const isAdminOrManager = canAccessPulseAdmin(session.role);
  const isAuthor = await isEntryAuthor(session, entry.author_user_id);
  if (!isAuthor && !isAdminOrManager) {
    return NextResponse.json({ error: 'Only the author or an admin/manager can edit this entry' }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const allowed = ['description', 'install_guide', 'source_url'] as const;
  const updates: EntryUpdate = { updated_at: Math.floor(Date.now() / 1000) };
  let hasField = false;

  for (const key of allowed) {
    if (key in body) { updates[key] = body[key]; hasField = true; }
  }
  if ('source_url' in body) {
    const sourceUrl = normaliseSourceUrl(body.source_url);
    if (sourceUrl === undefined) return NextResponse.json({ error: SOURCE_URL_ERROR }, { status: 400 });
    updates.source_url = sourceUrl;
    // They were not shown the link to its use case, so saving the form blank must not remove it.
    if (sourceUrl === null && isUseCaseLink(entry.source_url) && !sessionCan(session, 'usecases.overview')) delete updates.source_url;
  }

  // department is a separate, stricter gate: admin/manager only, regardless
  // of authorship — an author who isn't admin/manager cannot restrict their
  // own entry to a department.
  if ('department' in body) {
    if (!isAdminOrManager) {
      return NextResponse.json({ error: 'Only an admin or manager can set department' }, { status: 403 });
    }
    updates.department = body.department;
    hasField = true;
  }

  if (!hasField) return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 });

  const updatedRows = await client.update(e).set(updates).where(eq(e.id, id)).returning();

  return NextResponse.json(updatedRows[0]);
}
