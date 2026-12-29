// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { sql } from 'drizzle-orm';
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

  // Each name is put on the Board once a run.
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
      if (!stored.has(r.name)) {
        const name = r.name;
        stored.set(name, await client.transaction(async tx => registerSkill(tx as never, await nameInUse(tx as never, name), surface)));
      }
    }
    if (found.length > 0) {
      await client.execute(sql`
        UPDATE cowork_skill_invocations i SET skill_name = f.name
        FROM unnest(${sql.param(found.map(r => r.id))}::text[], ${sql.param(found.map(r => stored.get(r.name)!))}::text[]) AS f(id, name)
        WHERE i.id = f.id AND i.skill_name = ${UNNAMED_SKILL}`);
      named += found.length;
    }
    if (rows.length < BATCH) break;
  }
  await setConfigValue('skillNamesLastRun', String(nowS));
  return { looked, named };
}

/**
 * Model calls name Anthropic's skills without their prefix ("docs") where their uses carry it
 * ("anthropic-skills:docs"). Once the prefixed one has been seen, both count as it, unless the
 * plain name is a skill of its own on the Board.
 */
async function nameInUse(tx: Awaited<ReturnType<typeof getTypedClient>>, name: string): Promise<string> {
  if (name.includes(':')) return name;
  const prefixed = `anthropic-skills:${name}`;
  const seen = await rawAll<{ name: string }>(tx, sql`SELECT name FROM skill_library_entries WHERE name IN (${prefixed}, ${name})`);
  return seen.length === 1 && seen[0].name === prefixed ? prefixed : name;
}
