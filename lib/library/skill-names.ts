// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { registerSkill } from '@/lib/library/register-skill';

/** What Claude sends in place of a skill's name on its use, when tool details are off. */
export const UNNAMED_SKILL = 'custom_skill';
/** What it sends in place of a name on a model call. */
const PLACEHOLDERS = ['custom_skill', 'custom', 'third-party'];
const HOUR = 3600;
/** A use is looked at once its model calls have had time to arrive, and again for two days after. */
const SETTLE_S = HOUR;
const LOOK_BACK_S = 2 * 24 * HOUR;
const BATCH = 500;

interface Found { seq: string; id: string; surface: string; name: string | null }

/**
 * Gives a skill used without its name the name Claude sent on the model calls the skill made.
 *
 * Only where there is no doubt: after the use and before the session's next skill, every named model
 * call carries one and the same real name, none of them was a subagent's, and no call in the session
 * up to then carried that name, so it is not an earlier skill still running. A second counts as "up
 * to then": the call that starts a skill can end in the same one. A skill used just before, with no
 * call of the main conversation in between, was started together with this one, so the calls after
 * could be either's. Anything else stays unnamed.
 */
export async function fillSkillNames(nowS = Math.floor(Date.now() / 1000)): Promise<{ looked: number; named: number } | null> {
  const client = await getTypedClient();
  const last = Number(await getConfigValue('skillNamesLastRun')) || 0;
  if (last && nowS - last < HOUR) return null;
  // The first run reads everything still stored.
  const since = last ? last - LOOK_BACK_S : 0;
  const placeholders = sql.join(PLACEHOLDERS.map(p => sql`${p}`), sql`, `);

  // Each name is put on the Board once a run, by product.
  const stored = new Map<string, string>();
  let looked = 0, named = 0, after = '0';
  for (;;) {
    const rows = await rawAll<Found>(client, sql`
      WITH u AS (
        SELECT seq, id, surface, session_id, prompt_id, occurred_at FROM cowork_skill_invocations
        WHERE skill_name = ${UNNAMED_SKILL} AND source = 'otel' AND prompt_id IS NOT NULL
          AND occurred_at >= ${since} AND occurred_at < ${nowS - SETTLE_S} AND seq > ${after}::bigint
        ORDER BY seq LIMIT ${BATCH}
      )
      SELECT u.seq::text AS seq, u.id, u.surface,
             CASE WHEN NOT near.same_second AND calls.names = 1 AND NOT calls.subagent AND calls.name NOT IN (${placeholders})
                   AND NOT EXISTS (SELECT 1 FROM cowork_messages m
                     WHERE u.surface = 'cowork' AND m.session_id = u.session_id AND m.message_type = 'cowork_api_request'
                       AND m.occurred_at <= u.occurred_at AND m.skill_name = calls.name)
                   AND NOT EXISTS (SELECT 1 FROM code_assistant_meta a
                     WHERE u.surface = 'code' AND a.session_id = u.session_id
                       AND a.occurred_at <= u.occurred_at AND a.skill_name = calls.name)
                   AND (near.prev IS NULL
                     OR EXISTS (SELECT 1 FROM cowork_messages m
                       WHERE u.surface = 'cowork' AND m.session_id = u.session_id AND m.message_type = 'cowork_api_request'
                         AND m.occurred_at > near.prev AND m.occurred_at <= u.occurred_at AND m.agent_name IS NULL)
                     OR EXISTS (SELECT 1 FROM code_assistant_meta a
                       WHERE u.surface = 'code' AND a.session_id = u.session_id
                         AND a.occurred_at > near.prev AND a.occurred_at <= u.occurred_at AND a.agent_name IS NULL))
                  THEN calls.name END AS name
      FROM u
      CROSS JOIN LATERAL (
        SELECT MIN(o.occurred_at) FILTER (WHERE o.occurred_at > u.occurred_at) AS next,
               MAX(o.occurred_at) FILTER (WHERE o.occurred_at < u.occurred_at) AS prev,
               COALESCE(BOOL_OR(o.occurred_at = u.occurred_at), false) AS same_second
        FROM cowork_skill_invocations o
        WHERE o.session_id = u.session_id AND o.id <> u.id
      ) near
      CROSS JOIN LATERAL (
        SELECT COUNT(DISTINCT c.skill_name) AS names, MIN(c.skill_name) AS name,
               COALESCE(BOOL_OR(c.skill_name IS NOT NULL AND c.agent_name IS NOT NULL), false) AS subagent FROM (
          SELECT m.skill_name, m.agent_name, m.occurred_at FROM cowork_messages m
          WHERE u.surface = 'cowork' AND m.prompt_id = u.prompt_id AND m.session_id = u.session_id AND m.message_type = 'cowork_api_request'
          UNION ALL
          SELECT a.skill_name, a.agent_name, a.occurred_at FROM code_assistant_meta a
          WHERE u.surface = 'code' AND a.prompt_id = u.prompt_id AND a.session_id = u.session_id
        ) c WHERE c.occurred_at > u.occurred_at AND (near.next IS NULL OR c.occurred_at < near.next)
      ) calls
      ORDER BY u.seq
    `);
    if (rows.length === 0) break;
    looked += rows.length;
    after = rows[rows.length - 1].seq;

    const found = rows.filter((r): r is Found & { name: string } => r.name !== null);
    for (const r of found) {
      const surface = r.surface === 'code' ? 'code' : 'cowork';
      const key = `${surface}:${r.name}`;
      if (!stored.has(key)) {
        const name = r.name;
        stored.set(key, await client.transaction(async tx => registerSkill(tx as never, await nameInUse(tx as never, name, surface), surface)));
      }
    }
    if (found.length > 0) {
      await client.execute(sql`
        UPDATE cowork_skill_invocations i SET skill_name = f.name
        FROM unnest(${sql.param(found.map(r => r.id))}::text[], ${sql.param(found.map(r => stored.get(`${r.surface === 'code' ? 'code' : 'cowork'}:${r.name}`)!))}::text[]) AS f(id, name)
        WHERE i.id = f.id AND i.skill_name = ${UNNAMED_SKILL}`);
      named += found.length;
    }
    if (rows.length < BATCH) break;
  }
  await joinSpellings(client);
  await setConfigValue('skillNamesLastRun', String(nowS));
  return { looked, named };
}

/**
 * Cowork's model calls name a skill without the prefix its uses carry: "docs" for
 * "anthropic-skills:docs", which is how claude.ai sends every skill it holds, an organisation's
 * own included. Once the prefixed name has been seen both count as it, unless somebody has claimed
 * the plain one, made it from a use case or kept it to a department. A claimed one stays claimed
 * when its author is erased.
 *
 * Claude Code is different: there a plain name can be a skill of its own (its built-in code-review
 * is not anthropic-skills:code-review), so one already on the Board stays as it is.
 */
const sameSkill = (plain: string, prefixed: string): SQL => sql.raw(`(${prefixed}.name = 'anthropic-skills:' || ${plain}.name
  AND ${plain}.name NOT LIKE '%:%' AND ${plain}.type = 'skill' AND ${plain}.author_user_id IS NULL
  AND (${plain}.is_published = 0 OR ${plain}.source = 'anthropic') AND ${plain}.department IS NULL
  AND NOT EXISTS (SELECT 1 FROM use_case_skill_drafts d WHERE d.library_entry_id = ${plain}.id))`);

async function nameInUse(tx: Awaited<ReturnType<typeof getTypedClient>>, name: string, surface: 'cowork' | 'code'): Promise<string> {
  if (name.includes(':')) return name;
  const prefixed = `anthropic-skills:${name}`;
  const [found] = await rawAll<{ plain: boolean; same: boolean }>(tx, sql`
    SELECT b.id IS NOT NULL AS plain, COALESCE(${sameSkill('b', 'p')}, false) AS same
    FROM skill_library_entries p LEFT JOIN skill_library_entries b ON b.name = ${name}
    WHERE p.name = ${prefixed}`);
  if (!found) return name;
  return !found.plain || (surface === 'cowork' && found.same) ? prefixed : name;
}

/** Cowork uses already stored under the plain name of a skill since seen with its prefix. */
async function joinSpellings(client: Awaited<ReturnType<typeof getTypedClient>>): Promise<void> {
  await client.execute(sql`
    UPDATE cowork_skill_invocations i SET skill_name = p.name
    FROM skill_library_entries b JOIN skill_library_entries p ON ${sameSkill('b', 'p')}
    WHERE i.skill_name = b.name AND i.surface = 'cowork' AND i.source = 'otel'`);
}
