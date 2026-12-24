// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Stores and reads spec-driven steps (table code_spec_steps, migration 0076; rules in lib/pulse/code/spec-steps.ts). Server-only. */
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll, rawRun, type Executes } from '@/lib/db/raw';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { redactPii } from '@/lib/pii/detect';
import { specSignFromPrompt, specSignFromSkill, specSignsFromTool, type SpecApproach, type SpecSign, type SpecStep, type SpecStepRow } from './spec-steps';

export type SpecProduct = 'claude' | 'openai';
export interface SpecContext { userId: string; sessionId: string; product: SpecProduct; occurredAt: number }

/** Writes the steps seen in one event. A step seen again in the same session only moves its times. */
export async function storeSpecSigns(tx: Executes, ctx: SpecContext, signs: Array<SpecSign | null>): Promise<void> {
  const seen = new Set<string>();
  for (const s of signs) {
    if (!s) continue;
    // A folder name can carry a person's details: masked like any stored text.
    const feature = s.feature ? redactPii(s.feature) : '';
    const key = `${s.approach}|${s.step}|${feature}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await rawRun(tx, sql`
      INSERT INTO code_spec_steps (user_id, session_id, product, approach, step, feature, first_at, last_at)
      VALUES (${ctx.userId}, ${ctx.sessionId}, ${ctx.product}, ${s.approach}, ${s.step}, ${feature}, ${ctx.occurredAt}, ${ctx.occurredAt})
      ON CONFLICT (user_id, session_id, approach, step, feature) DO UPDATE
        SET first_at = LEAST(code_spec_steps.first_at, excluded.first_at), last_at = GREATEST(code_spec_steps.last_at, excluded.last_at)`);
  }
}

const BACKFILL_KEY = 'specStepsBackfilled';
const PAGE = 2000;

/**
 * Once per hub: the steps in what is already stored, so the figures don't start empty. Commands come
 * from stored prompts and skill runs, files only where the hub kept agent actions (off by default).
 */
export async function backfillSpecSteps(): Promise<number> {
  if ((await getConfigValue(BACKFILL_KEY)) === 'true') return 0;
  const db = await getTypedClient();
  let found = 0;
  const each = async (source: 'prompts' | 'skills' | 'actions') => {
    let after = '';
    for (;;) {
      const rows = await rawAll<{ id: string; user_id: string; session_id: string; source: string; text: string | null; tool: string | null; occurred_at: number | string }>(db,
        source === 'prompts' ? sql`
          SELECT id, user_id, session_id, source, left(COALESCE(content_full, content_preview), 400) AS text, NULL AS tool, occurred_at FROM cowork_messages
           WHERE surface = 'code' AND message_type = 'code_user_message' AND user_id IS NOT NULL AND id > ${after}
             AND COALESCE(content_full, content_preview) ~* '^\\s*[/$]([a-z0-9_-]+:)?(speckit|opsx|openspec|kiro|bmad)'
           ORDER BY id LIMIT ${PAGE}`
        : source === 'skills' ? sql`
          SELECT id, user_id, session_id, source, skill_name AS text, NULL AS tool, occurred_at FROM cowork_skill_invocations
           WHERE surface = 'code' AND user_id IS NOT NULL AND id > ${after} AND skill_name ~* '(speckit|opsx|openspec|kiro|bmad)'
           ORDER BY id LIMIT ${PAGE}`
        : sql`
          SELECT id, user_id, session_id, source, command AS text, tool_name AS tool, occurred_at FROM agent_actions
           WHERE surface = 'code' AND outcome = 'succeeded' AND id > ${after} AND command ~* '(specs|openspec|_bmad-output)[\\\\/]'
           ORDER BY id LIMIT ${PAGE}`);
      for (const r of rows) {
        const signs = source === 'prompts' ? [specSignFromPrompt(r.text)] : source === 'skills' ? [specSignFromSkill(r.text)]
          : specSignsFromTool(r.tool, (r.text ?? '').split(', '));
        if (!signs.some(Boolean)) continue;
        found++;
        await storeSpecSigns(db, { userId: r.user_id, sessionId: r.session_id, product: r.source === 'otel' || r.source === 'compliance' || r.source === 'agent' ? 'claude' : 'openai', occurredAt: Number(r.occurred_at) }, signs);
      }
      if (rows.length < PAGE) return;
      after = rows[rows.length - 1].id;
    }
  };
  await each('prompts');
  await each('skills');
  await each('actions');
  await setConfigValue(BACKFILL_KEY, 'true');
  return found;
}

/** Every step of the people who did any since `since` (their earlier steps say how far a feature had got). */
export async function readSpecSteps(opts: { since: number; userIds?: string[]; product?: SpecProduct }): Promise<SpecStepRow[]> {
  if (opts.userIds && opts.userIds.length === 0) return [];
  const db = await getTypedClient();
  const who = opts.userIds ? sql`AND user_id IN (${sql.join(opts.userIds.map(id => sql`${id}`), sql`, `)})` : sql``;
  const what = opts.product ? sql`AND product = ${opts.product}` : sql``;
  const rows = await rawAll<{ user_id: string; session_id: string; approach: SpecApproach; step: SpecStep; feature: string; first_at: number | string; last_at: number | string }>(db, sql`
    SELECT user_id, session_id, approach, step, feature, first_at, last_at FROM code_spec_steps
     WHERE user_id IN (SELECT user_id FROM code_spec_steps WHERE last_at >= ${opts.since} ${who} ${what}) ${what}`);
  return rows.map(r => ({ userId: r.user_id, sessionId: r.session_id, approach: r.approach, step: r.step, feature: r.feature, firstAt: Number(r.first_at), lastAt: Number(r.last_at) }));
}
