// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Cost-centre resolution for chargeback. A department mapped in
 * `chargeback_dept_map` rolls up under its cost centre (name + optional GL
 * code); several departments may point at ONE centre (grouping). A department
 * with no mapping is its own implicit centre — so the feature works with zero
 * mapping rows on day one.
 *
 * Follows the pattern in lib/db/queries.ts / lib/pulse/code/dept.ts:
 * getTypedClient() + rawAll() for the JOIN below.
 * All read columns here are TEXT (department/name/code) — no numeric/bigint
 * coercion is needed.
 */
import { sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';

export interface ResolvedCentre { name: string; code: string | null; }

/** department (verbatim) -> its mapped cost centre. Unmapped depts are absent. */
export async function resolveDeptToCentre(): Promise<Map<string, ResolvedCentre>> {
  const db = await getTypedClient();
  const rows = await rawAll<{ department: string; name: string; code: string | null }>(
    db,
    sql`
     SELECT m.department AS department, c.name AS name, c.code AS code
     FROM chargeback_dept_map m
     JOIN chargeback_cost_centres c ON c.id = m.cost_centre_id`
  );
  const map = new Map<string, ResolvedCentre>();
  for (const r of rows) map.set(r.department, { name: r.name, code: r.code });
  return map;
}
