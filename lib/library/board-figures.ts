// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The S&C Board's use counts: how often each skill and connector is used, by whom and in which
// departments. The same for everyone, and counted over every use still held, so they are kept
// (lib/kept-figures.ts) and at most a few minutes behind. Entries, claims, votes and who may see
// what are read afresh on every visit.
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { keptFigures } from '@/lib/kept-figures';
import { getConnectorReadWriteCounts } from '@/lib/pulse/mcp-classify';
import { notBoardHiddenConnector } from '@/lib/library/built-in-connectors';
import type { BoardUses } from '@/lib/library/visible-uses';

type Num = number | string;

export interface PersonUses { user_id: string; skill_count: number; connector_count: number; total_count: number }

export interface BoardFigures {
  /** One row per skill or connector used, as JSON for jsonb_to_recordset (see usesTable). */
  uses: string;
  /** Skill uses in the last 7 days. */
  skillUsesThisWeek: number;
  /** Everyone with a use, most first. */
  people: PersonUses[];
  departments: Array<{ department: string; user_count: number; skill_uses: number; connector_uses: number; total_uses: number }>;
  readWrite: Awaited<ReturnType<typeof getConnectorReadWriteCounts>>;
  /** Epoch seconds of the earliest use counted, null with none. Absent on figures kept before it was added. */
  since?: number | null;
}

/** SQL: the kept use counts as a table, one row per kind and name. */
export function usesTable(figures: BoardFigures) {
  return sql`jsonb_to_recordset(${figures.uses}::jsonb) AS inv(kind text, name text, cnt bigint, ucnt bigint, wcnt bigint, wucnt bigint, pcnt bigint)`;
}

export function boardFigures(uses: BoardUses): Promise<BoardFigures> {
  return keptFigures(`board-uses:${uses.shown ? 'all' : 'claude'}`, () => countBoardUses(uses));
}

async function countBoardUses(uses: BoardUses): Promise<BoardFigures> {
  const client = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const weekAgo = now - 7 * 86400;
  const twoWeeksAgo = now - 14 * 86400;
  const connectorUses = sql`${uses.connectors} WHERE ${notBoardHiddenConnector(sql.raw('mcp_server'))}`;
  // Per person first: each person's own counts, which the leaderboard and the departments share.
  const perPerson = sql`
    SELECT u.id AS user_id, u.department, COALESCE(s.n, 0) AS skill_count, COALESCE(c.n, 0) AS connector_count
      FROM users u
      LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM ${uses.skills} GROUP BY user_id) s ON s.user_id = u.id
      LEFT JOIN (SELECT user_id, COUNT(*) AS n FROM ${connectorUses} GROUP BY user_id) c ON c.user_id = u.id
     WHERE COALESCE(s.n, 0) + COALESCE(c.n, 0) > 0`;

  const [counts, week, people, readWrite, first] = await Promise.all([
    // Skill uses and connector uses as one set, tagged by kind, so a connector counts its
    // connector uses and a skill its skill uses, and a skill and a connector that share a name
    // never mix. Connector uses leave out the same built-in servers as everywhere else on the Board.
    rawAll<{ kind: string; name: string; cnt: Num; ucnt: Num; wcnt: Num; wucnt: Num; pcnt: Num }>(client, sql`
      SELECT kind, name, COUNT(*) AS cnt, COUNT(DISTINCT user_id) AS ucnt,
             COUNT(*) FILTER (WHERE occurred_at >= ${weekAgo}) AS wcnt,
             COUNT(DISTINCT user_id) FILTER (WHERE occurred_at >= ${weekAgo}) AS wucnt,
             COUNT(*) FILTER (WHERE occurred_at >= ${twoWeeksAgo} AND occurred_at < ${weekAgo}) AS pcnt
        FROM (
          SELECT 'skill' AS kind, skill_name AS name, user_id, occurred_at FROM ${uses.skills}
          UNION ALL
          SELECT 'connector' AS kind, mcp_server AS name, user_id, occurred_at FROM ${connectorUses}
        ) board_uses
       GROUP BY kind, name`),
    rawAll<{ n: Num }>(client, sql`SELECT COUNT(*) AS n FROM ${uses.skills} WHERE occurred_at >= ${weekAgo}`),
    rawAll<{ user_id: string; department: string | null; skill_count: Num; connector_count: Num }>(client, sql`
      SELECT * FROM (${perPerson}) p ORDER BY skill_count + connector_count DESC`),
    getConnectorReadWriteCounts(),
    rawAll<{ s: Num | null }>(client, sql`
      SELECT LEAST((SELECT MIN(occurred_at) FROM ${uses.skills}), (SELECT MIN(occurred_at) FROM ${connectorUses})) AS s`),
  ]);

  // Every department with a use is listed, and its people are those with at least one use, not its headcount.
  const departments = new Map<string, BoardFigures['departments'][number]>();
  for (const p of people) {
    if (!p.department) continue;
    const d = departments.get(p.department) ?? { department: p.department, user_count: 0, skill_uses: 0, connector_uses: 0, total_uses: 0 };
    departments.set(p.department, d);
    d.user_count += 1;
    d.skill_uses += Number(p.skill_count);
    d.connector_uses += Number(p.connector_count);
    d.total_uses += Number(p.skill_count) + Number(p.connector_count);
  }

  return {
    uses: JSON.stringify(counts),
    skillUsesThisWeek: Number(week[0]?.n ?? 0),
    people: people.map(p => ({
      user_id: p.user_id, skill_count: Number(p.skill_count), connector_count: Number(p.connector_count),
      total_count: Number(p.skill_count) + Number(p.connector_count),
    })),
    departments: [...departments.values()].sort((a, b) => b.total_uses - a.total_uses),
    readWrite,
    since: first[0]?.s == null ? null : Number(first[0].s),
  };
}
