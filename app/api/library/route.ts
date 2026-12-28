// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Follows the
// standard pattern: getTypedClient() + schema.<table> for
// straightforward single-table aggregates/lookups (via the query builder, so
// bigint columns like created_at/updated_at decode to `number` automatically),
// and rawAll() (lib/db/raw.ts) for the composite multi-subquery-join gamification-signal reads
// (browse listing, skills-to-try, dept-picks, recent entries) — every COUNT/SUM aggregate
// from those raw reads is Number()-coerced (bigint/numeric come
// back as STRINGS on Postgres), and every entries-table bigint column
// (created_at/updated_at) touched by a raw read is likewise coerced, since
// raw execute() bypasses the query builder's schema-aware bigint codec.
//
// One strict-Postgres query shape:
//   - deptPicks: Postgres requires every non-aggregated SELECT column to be
//     part of the GROUP BY. Since `name` is UNIQUE (not just grouped-by),
//     grouping by the rest of the entry columns changes nothing about the result.
//
// Case-insensitive search: the `q` name/description search uses
// ILIKE, since Postgres LIKE is case-sensitive.
import { entryProducts } from '@/lib/library/products';
import { boardFigures, usesTable } from '@/lib/library/board-figures';
import { boardUses, hideOpenAiOnlyEntries } from '@/lib/library/visible-uses';
import { NextRequest, NextResponse } from 'next/server';
import { confirmedPersonDepartment } from '@/lib/auth/person-department';
import { isUseCaseLink, normaliseSourceUrl, SOURCE_URL_ERROR } from '@/lib/library/source-url';
import { callerPersonId } from '@/lib/library/author';
import { and, desc, eq, gte, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { canAccessOrgOverview, getAdminSession } from '@/lib/auth/admin-auth';
import { rawAll } from '@/lib/db/raw';
import { notRestrictedElsewhere } from '@/lib/library/department-rule';
import { navForbidden, sessionCan } from '@/lib/auth/nav-access';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { alias } from 'drizzle-orm/pg-core';
import { notBoardHiddenConnector, entryNotBoardHidden } from '@/lib/library/built-in-connectors';

export const dynamic = 'force-dynamic';

interface LibraryEntry {
  id: number;
  name: string;
  type: string;
  surface: string;
  description: string | null;
  author_user_id: string | null;
  author_name: string | null;
  is_published: number;
  install_guide: string | null;
  source_url: string | null;
  created_at: number | string;
  updated_at: number | string;
  invocation_count: number | string;
  user_count: number | string;
  vote_count: number | string;
  user_voted: number | string;
  week_count: number | string;
  week_user_count: number | string;
  prev_week_count: number | string;
  reads?: number;
  writes?: number;
}

export async function GET(req: NextRequest) {
  const session = await getAdminSession(req);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const navDenied = navForbidden(session, ['library']);
  if (navDenied) return navDenied;

  const { searchParams } = new URL(req.url);
  const type       = searchParams.get('type') ?? '';
  const surface     = searchParams.get('surface') ?? '';
  const sort        = searchParams.get('sort') ?? 'most_used';
  const claimed     = searchParams.get('claimed') ?? '';
  const source      = searchParams.get('source') ?? '';
  const q           = searchParams.get('q') ?? '';
  const deptFilter  = searchParams.get('department') ?? '';
  const page    = Math.max(1, parseInt(searchParams.get('page') ?? '1', 10));
  const perPage = Math.min(200, Math.max(1, parseInt(searchParams.get('per_page') ?? '20', 10)));

  const client = await getTypedClient();
  const weekAgo = Math.floor(Date.now() / 1000) - 7 * 86400;
  const userId = session.userId ?? '';
  // Stage 1: who the caller is, and which uses the Board counts. Neither
  // depends on the other, so both are looked up at the same time.
  // The caller's person record (users.id), not their sign-in id: the two
  // differ for admin-created and linked accounts, whose uses, standing,
  // skills to try and department picks are recorded against the person.
  const [callerPerson, uses] = await Promise.all([callerPersonId(session), boardUses()]);
  const personId = callerPerson ?? '';
  // Votes are written with the sign-in id (the vote route); older ones may
  // carry the person id, so either counts as the caller's own vote.
  const voterIds = [...new Set([userId, personId].filter(Boolean))];

  // Stage 2: the caller's department, which needs the person id above and
  // which the visibility filter below needs.
  const u0 = schema.users;
  const userDeptRows0 = personId
    ? await client.select({ department: u0.department }).from(u0).where(eq(u0.id, personId))
    : [];
  const userDept = userDeptRows0[0]?.department ?? null;
  // "The caller's department" for VISIBILITY GATING
  // is the union of session.department (admin_users) and the users-table
  // department looked up above — an entry restricted to either one is
  // visible to that caller. `userDept` itself is left untouched everywhere
  // else (dept_picks/user_dept are a personalised-picks feature keyed on
  // the users-table department specifically, not a security gate).
  // Dedupe: the common case is both sources
  // agreeing, which without this would produce a redundant
  // `e.department = $1 OR e.department = $2` with identical values.
  const callerDepts = [...new Set([session.department, await confirmedPersonDepartment(personId)].filter((d): d is string => Boolean(d)))];
  const seesEverything = canAccessOrgOverview(session.role);
  // Shared OR-fragment ("department matches any of the caller's known
  // departments"), reused by the main listing condition below AND by
  // skills_to_try further down — both visibility gates must use the same
  // callerDepts union.
  const deptOr = callerDepts.length
    ? sql`(${sql.join(callerDepts.map(d => sql`e.department = ${d}`), sql` OR `)})`
    : sql`false`;

  // ChatGPT and Codex hidden (the OpenAI panel): the Board counts Claude's uses
  // only (`uses`, looked up in stage 1).
  // Entries used only in ChatGPT or Codex, left out of the listing and every
  // count below while those are hidden, so the counts always match the list.
  const openAiScope = uses.shown ? undefined : hideOpenAiOnlyEntries();
  const conditions: SQL[] = [];
  if (openAiScope) conditions.push(openAiScope);
  // Claude's own connectors and skills are never listed or counted (lib/library/built-in-connectors.ts).
  conditions.push(entryNotBoardHidden(sql.raw('e.type'), sql.raw('e.name')));
  if (type) conditions.push(sql`e.type = ${type}`);
  if (surface && surface !== 'both') conditions.push(sql`(e.surface = ${surface} OR e.surface = 'both')`);
  if (surface === 'both') conditions.push(sql`e.surface = 'both'`);
  if (claimed === 'true')  conditions.push(sql`e.is_published = 1`);
  if (claimed === 'false') conditions.push(sql`e.is_published = 0`);
  if (source) conditions.push(sql`e.source = ${source}`);
  // Department visibility: unclaimed entries always stay visible (needed
  // for discovery/claiming); a claimed entry is visible if org-wide (null),
  // matches the caller's own department (either source, see callerDepts
  // above), or the caller has an org-overview role (admin/manager/viewer).
  if (!seesEverything) {
    conditions.push(sql`(e.is_published = 0 OR e.department IS NULL OR ${deptOr})`);
  }
  if (deptFilter === 'mine' && callerDepts.length) {
    const mineOr = sql.join(callerDepts.map(d => sql`e.department = ${d}`), sql` OR `);
    conditions.push(sql`(e.department IS NULL OR (${mineOr}))`);
  }
  if (q) {
    const pattern = `%${q}%`;
    // Postgres LIKE is case-sensitive; ILIKE keeps the search
    // case-insensitive.
    conditions.push(
      sql`(e.name ILIKE ${pattern} OR e.description ILIKE ${pattern})`,
    );
  }
  const whereSql = conditions.length ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``;

  const orderMap: Record<string, string> = {
    most_used:  'invocation_count DESC',
    // Postgres takes an output name on its own here, but not inside a calculation.
    trending:   '(COALESCE(inv.wcnt, 0) - COALESCE(inv.pcnt, 0)) DESC',
    most_voted: 'vote_count DESC',
    newest:     'e.created_at DESC',
  };
  // orderBy is resolved from the fixed orderMap above (never raw user input),
  // so interpolating it via sql.raw is safe.
  const orderBy = orderMap[sort] ?? orderMap.most_used;

  const entryKind = sql`(CASE WHEN e.type = 'connector' THEN 'connector' ELSE 'skill' END)`;

  // Aliased `e`, so the raw hideOpenAiOnlyEntries() condition (written against
  // `e`) applies to these query-builder reads too.
  const e = alias(schema.skillLibraryEntries, 'e');
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;
  const notHidden = entryNotBoardHidden(sql`${e.type}`, sql`${e.name}`);

  // Same department-visibility gate as the main listing above, so the
  // headline stats/capability aggregates can never inflate past what the
  // caller can actually see (a department-restricted entry the caller
  // cannot view/claim must not count toward these totals either).
  const visibilityWhere = seesEverything
    ? undefined
    : callerDepts.length
      ? or(eq(e.is_published, 0), isNull(e.department), ...callerDepts.map(d => eq(e.department, d)))
      : or(eq(e.is_published, 0), isNull(e.department));

  // How often everything is used: kept figures, the same for everyone (lib/library/board-figures.ts).
  const figures = await boardFigures(uses);
  // The caller's own standing, even outside the top five.
  const myRank = figures.people.findIndex(p => p.user_id === personId);

  // Stage 3: every read below depends only on the caller and filters worked
  // out above, not on each other, so they all run at the same time.
  const [
    rowsRaw,
    countRows,
    unclaimedRows,
    unclaimedInUseRows,
    statsRows,
    newThisWeekRows,
    skillsToTryRaw,
    deptPicksRaw,
    recentEntriesRaw,
    leaderNames,
  ] = await Promise.all([
    rawAll<LibraryEntry>(client, sql`
    SELECT
      e.*,
      u.display_name   AS author_name,
      COALESCE(inv.cnt, 0)  AS invocation_count,
      COALESCE(inv.ucnt, 0) AS user_count,
      COALESCE(v.vcnt, 0)   AS vote_count,
      COALESCE(mv.voted, 0) AS user_voted,
      COALESCE(inv.wcnt, 0)  AS week_count,
      COALESCE(inv.wucnt, 0) AS week_user_count,
      COALESCE(inv.pcnt, 0)  AS prev_week_count
    FROM skill_library_entries e
    LEFT JOIN users u ON u.id = e.author_user_id
    LEFT JOIN ${usesTable(figures)} ON inv.name = e.name AND inv.kind = ${entryKind}
    LEFT JOIN (
      SELECT entry_id, COUNT(*) AS vcnt FROM skill_library_votes GROUP BY entry_id
    ) v ON v.entry_id = e.id
    LEFT JOIN (
      SELECT DISTINCT entry_id, 1 AS voted FROM skill_library_votes
      WHERE ${voterIds.length ? sql`voter_user_id IN (${sql.join(voterIds.map(id => sql`${id}`), sql`, `)})` : sql`false`}
    ) mv ON mv.entry_id = e.id
    ${whereSql}
    ORDER BY ${sql.raw(orderBy)}, e.id
    LIMIT ${perPage} OFFSET ${(page - 1) * perPage}
  `),

    rawAll<{ total: number | string }>(client, sql`
    SELECT COUNT(*) AS total FROM skill_library_entries e ${whereSql}
  `),

    client
      .select({ cnt: sql<number | string>`COUNT(*)` })
      .from(e)
      .where(and(eq(e.is_published, 0), eq(e.source, 'org'), notHidden, openAiScope)),

    // The banner's count: unclaimed entries someone has actually used.
    rawAll<{ cnt: number | string }>(client, sql`
    SELECT COUNT(*) AS cnt FROM skill_library_entries e
    WHERE e.is_published = 0 AND e.source = 'org' AND ${entryNotBoardHidden(sql.raw('e.type'), sql.raw('e.name'))}
    ${openAiScope ? sql`AND ${openAiScope}` : sql``}
    AND EXISTS (SELECT 1 FROM ${usesTable(figures)} WHERE inv.name = e.name AND inv.kind = ${entryKind})
  `),

    // The headline stats and the capability figures read the same entries
    // under the same filter, so one read returns both.
    client
      .select({
        skill_count: sql<number | string | null>`SUM(CASE WHEN ${e.type} = 'skill' THEN 1 ELSE 0 END)`,
        connector_count: sql<number | string | null>`SUM(CASE WHEN ${e.type} = 'connector' THEN 1 ELSE 0 END)`,
        claimed: sql<number | string | null>`SUM(CASE WHEN ${e.is_published} = 1 THEN 1 ELSE 0 END)`,
        total: sql<number | string>`COUNT(*)`,
      })
      .from(e)
      .where(and(eq(e.source, 'org'), notHidden, openAiScope, visibilityWhere)),

    client
      .select({ cnt: sql<number | string>`COUNT(*)` })
      .from(e)
      .where(and(gte(e.created_at, weekAgo), eq(e.source, 'org'), notHidden, openAiScope, visibilityWhere)),

    // Skills the org uses that the current user hasn't tried. Department
    // visibility here uses the same callerDepts union (deptOr, built above)
    // as the main listing/detail routes — an entry restricted to either
    // session.department or the users-table department is visible.
    personId ? rawAll<{
    id: number; name: string; type: string; description: string | null; install_guide: string | null;
    invocation_count: number | string; user_count: number | string;
  }>(client, sql`
    SELECT e.id, e.name, e.type, e.description, e.install_guide, COALESCE(inv.cnt, 0) AS invocation_count, COALESCE(inv.ucnt, 0) AS user_count
    FROM skill_library_entries e
    JOIN ${usesTable(figures)} ON inv.name = e.name AND inv.kind = 'skill'
    WHERE e.is_published = 1 AND e.source = 'org'
    AND ${entryNotBoardHidden(sql.raw('e.type'), sql.raw('e.name'))}
    AND (e.department IS NULL OR ${deptOr})
    AND e.name NOT IN (
      SELECT DISTINCT skill_name FROM ${uses.skills} WHERE user_id = ${personId}
    )
    ORDER BY invocation_count DESC
    LIMIT 5
  `) : Promise.resolve([]),

    // userDept was already computed above (needed by the visibility filter).
    // Postgres requires every non-aggregated SELECT column in GROUP BY. `name` is UNIQUE, so grouping by the full set
    // of entry columns below changes nothing about the result.
    userDept ? rawAll<{
    id: number; name: string; type: string; description: string | null; install_guide: string | null;
    invocation_count: number | string; user_count: number | string;
  }>(client, sql`
    SELECT e.id, e.name, e.type, e.description, e.install_guide,
           COUNT(csi.id)               AS invocation_count,
           COUNT(DISTINCT csi.user_id) AS user_count
    FROM skill_library_entries e
    JOIN cowork_skill_invocations csi ON csi.skill_name = e.name
    JOIN users u ON u.id = csi.user_id
    WHERE e.is_published = 1 AND u.department = ${userDept} AND (e.department IS NULL OR e.department = ${userDept})
    AND ${entryNotBoardHidden(sql.raw('e.type'), sql.raw('e.name'))}
    GROUP BY e.id, e.name, e.type, e.description, e.install_guide
    ORDER BY invocation_count DESC
    LIMIT 6
  `) : Promise.resolve([]),

    // New to the board: claimed entries first recorded this week, under the page's own department rule.
    rawAll<{
    id: number; name: string; type: string; description: string | null; install_guide: string | null;
    author_name: string | null; created_at: number | string;
  }>(client, sql`
    SELECT e.id, e.name, e.type, e.description, e.install_guide, u.display_name AS author_name, e.created_at
    FROM skill_library_entries e
    LEFT JOIN users u ON u.id = e.author_user_id
    WHERE e.is_published = 1 AND e.source = 'org' AND e.created_at >= ${weekAgo}
    AND ${entryNotBoardHidden(sql.raw('e.type'), sql.raw('e.name'))}
    ${seesEverything ? sql`` : sql`AND (e.department IS NULL OR ${deptOr})`}
    ${openAiScope ? sql`AND ${openAiScope}` : sql``}
    ORDER BY e.created_at DESC
    LIMIT 6
  `),

    // The leaderboard's names, read afresh so a renamed person shows at once.
    client.select({ id: u0.id, name: u0.display_name }).from(u0).where(inArray(u0.id, figures.people.slice(0, 5).map(p => p.user_id))),
  ]);

  // Number() coercion: the six join-derived aggregates, plus the entries
  // table's own bigint (pg) created_at/updated_at columns (raw execute()
  // bypasses the query builder's schema-aware bigint decode).
  const rows: LibraryEntry[] = rowsRaw.map(r => ({
    ...r,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
    invocation_count: Number(r.invocation_count),
    user_count: Number(r.user_count),
    vote_count: Number(r.vote_count),
    user_voted: Number(r.user_voted),
    week_count: Number(r.week_count),
    week_user_count: Number(r.week_user_count),
    prev_week_count: Number(r.prev_week_count),
  }));

  const total = Number(countRows[0]?.total ?? 0);
  const unclaimedCount = Number(unclaimedRows[0]?.cnt ?? 0);
  const unclaimedInUseCount = Number(unclaimedInUseRows[0]?.cnt ?? 0);
  const skillCount = Number(statsRows[0]?.skill_count ?? 0);
  const connectorCount = Number(statsRows[0]?.connector_count ?? 0);
  const capabilityClaimed = Number(statsRows[0]?.claimed ?? 0);
  const capabilityTotal = Number(statsRows[0]?.total ?? 0);
  const newThisWeekCount = Number(newThisWeekRows[0]?.cnt ?? 0);

  const names = new Map(leaderNames.map(n => [n.id, n.name]));
  const leaderboard = figures.people.slice(0, 5).map(p => ({ user_id: p.user_id, display_name: names.get(p.user_id) ?? null, skill_count: p.skill_count, connector_count: p.connector_count, total_count: p.total_count }));

  // Stage 4: reads that need stage 3's answers. Each leaderboard person's top
  // skills and connectors (for the hover cards) need the leaderboard, and each
  // listed entry's product tags need the listing; the three run together.
  // An entry restricted to a department is not named to contributors elsewhere, here as in the listing.
  const visible = seesEverything ? sql`TRUE` : sql`(e.department IS NULL OR ${deptOr})`;
  const leaderboardIds = leaderboard.map(x => x.user_id);
  const [topSkillRowsRaw, topConnectorRowsRaw, products] = await Promise.all([
    leaderboardIds.length
      ? client
          .select({ user_id: csi.user_id, skill_name: csi.skill_name, cnt: sql<number | string>`COUNT(*)` })
          .from(csi)
          .where(and(inArray(csi.user_id, leaderboardIds), notRestrictedElsewhere(sql`${csi.skill_name}`, sql`FALSE`, visible), uses.claudeOnly))
          .groupBy(csi.user_id, csi.skill_name)
          .orderBy(csi.user_id, desc(sql`COUNT(*)`))
      : Promise.resolve([]),
    leaderboardIds.length
      ? client
          .select({ user_id: cmi.user_id, mcp_server: cmi.mcp_server, cnt: sql<number | string>`COUNT(*)` })
          .from(cmi)
          .where(and(inArray(cmi.user_id, leaderboardIds), notRestrictedElsewhere(sql`${cmi.mcp_server}`, sql`TRUE`, visible), notBoardHiddenConnector(sql`${cmi.mcp_server}`), uses.claudeOnly))
          .groupBy(cmi.user_id, cmi.mcp_server)
          .orderBy(cmi.user_id, desc(sql`COUNT(*)`))
      : Promise.resolve([]),
    // Which products each entry is used in (Claude, ChatGPT, Codex), for its tags.
    entryProducts(rows, uses.shown),
  ]);
  const topSkillRows = topSkillRowsRaw.map(r => ({ ...r, cnt: Number(r.cnt) }));
  const topConnectorRows = topConnectorRowsRaw.map(r => ({ ...r, cnt: Number(r.cnt) }));

  // Group into maps: userId → top 3
  const topSkillsByUser = new Map<string, string[]>();
  for (const r of topSkillRows) {
    const list = topSkillsByUser.get(r.user_id) ?? [];
    if (list.length < 3) { list.push(r.skill_name); topSkillsByUser.set(r.user_id, list); }
  }
  const topConnectorsByUser = new Map<string, string[]>();
  for (const r of topConnectorRows) {
    const list = topConnectorsByUser.get(r.user_id) ?? [];
    if (list.length < 3) { list.push(r.mcp_server); topConnectorsByUser.set(r.user_id, list); }
  }

  const leaderboardWithDetails = leaderboard.map(x => ({
    ...x,
    top_skills: topSkillsByUser.get(x.user_id) ?? [],
    top_connectors: topConnectorsByUser.get(x.user_id) ?? [],
  }));

  const mine = figures.people[myRank];
  const userRankRow = mine
    ? { user_id: mine.user_id, rank: myRank + 1, total_count: mine.total_count, skill_count: mine.skill_count, connector_count: mine.connector_count }
    : null;

  const skillsToTry = skillsToTryRaw.map(r => ({ ...r, invocation_count: Number(r.invocation_count), user_count: Number(r.user_count) }));
  const deptPicks = deptPicksRaw.map(r => ({ ...r, invocation_count: Number(r.invocation_count), user_count: Number(r.user_count) }));
  const recentEntries = recentEntriesRaw.map(r => ({ ...r, created_at: Number(r.created_at) }));
  // A codified skill's link is to its use case, for people who have that page.
  const seesUseCases = sessionCan(session, 'usecases.overview');
  const entries = rows.map(r => {
    const rw = r.type === 'connector' ? figures.readWrite.get(r.name) : undefined;
    const weekCountNum = Number(r.week_count);
    const prevWeekCountNum = Number(r.prev_week_count);
    return {
      ...r,
      source_url: seesUseCases || !isUseCaseLink(r.source_url) ? r.source_url : null,
      trend_pct: prevWeekCountNum > 0
        ? Math.round(((weekCountNum - prevWeekCountNum) / prevWeekCountNum) * 100)
        : weekCountNum > 0 ? 100 : 0,
      ...(rw ? { reads: rw.reads, writes: rw.writes } : {}),
      products: products.get(r.name) ?? [],
    };
  });

  return NextResponse.json({
    entries,
    total,
    unclaimed_count: unclaimedCount,
    unclaimed_in_use_count: unclaimedInUseCount,
    stats: {
      skill_count:           skillCount,
      connector_count:       connectorCount,
      invocations_this_week: figures.skillUsesThisWeek,
      new_this_week:         newThisWeekCount,
    },
    capability: {
      claimed: capabilityClaimed,
      total:   capabilityTotal,
    },
    leaderboard: leaderboardWithDetails,
    user_rank: userRankRow,
    recent_entries: recentEntries,
    dept_breakdown: figures.departments,
    // The earliest use still held: uses past the retention window are deleted, so totals start here.
    uses_since: figures.since ?? null,
    has_department: callerDepts.length > 0,
    user_dept:  userDept,
    dept_picks: deptPicks,
    skills_to_try: skillsToTry,
  });
}

export async function POST(req: NextRequest) {
  const session = await getAdminSession(req);
  if (!session.authenticated) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const navDenied = navForbidden(session, ['library']);
  if (navDenied) return navDenied;

  const body = await req.json().catch(() => null);
  if (!body?.name) return NextResponse.json({ error: 'name is required' }, { status: 400 });
  if (!['skill', 'connector'].includes(body.type ?? 'skill')) {
    return NextResponse.json({ error: 'type must be skill or connector' }, { status: 400 });
  }
  const sourceUrl = normaliseSourceUrl(body.source_url);
  if (sourceUrl === undefined) return NextResponse.json({ error: SOURCE_URL_ERROR }, { status: 400 });

  const client = await getTypedClient();
  const e = schema.skillLibraryEntries;
  const now = Math.floor(Date.now() / 1000);

  // The caller's person record, not their sign-in id: the two differ for
  // admin-created and linked accounts, where the sign-in id would leave no
  // author recorded.
  const authorId = await callerPersonId(session);

  const existingEntryRows = await client
    .select({ id: e.id, is_published: e.is_published })
    .from(e)
    .where(eq(e.name, body.name));
  const existing = existingEntryRows[0];

  if (existing) {
    if (existing.is_published === 1) {
      return NextResponse.json({ error: 'An entry for this skill already exists' }, { status: 409 });
    }

    // .returning() (not a separate SELECT / lastInsertRowid) so the updated
    // record is read straight off the write.
    const updatedRows = await client
      .update(e)
      .set({
        description: body.description ?? null,
        author_user_id: authorId,
        is_published: 1,
        install_guide: body.install_guide ?? null,
        source_url: sourceUrl,
        updated_at: now,
      })
      .where(eq(e.id, existing.id))
      .returning();

    return NextResponse.json(updatedRows[0]);
  }

  // .returning() for the new id.
  const insertedRows = await client
    .insert(e)
    .values({
      name: body.name,
      type: body.type ?? 'skill',
      surface: body.surface ?? 'cowork',
      description: body.description ?? null,
      author_user_id: authorId,
      is_published: 1,
      install_guide: body.install_guide ?? null,
      source_url: sourceUrl,
      created_at: now,
      updated_at: now,
    })
    .returning();

  return NextResponse.json(insertedRows[0], { status: 201 });
}
