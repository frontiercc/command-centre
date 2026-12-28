// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Who was in each department in a past week, for the hourly runs' recounts, so
 * a move never rewrites the weeks before it.
 *
 * The rule is FinOps' (lib/finance/chargeback.ts): only a move the directory
 * recorded (department_history.is_move = 1) counts as one. A department set by
 * hand is a correction, so it stands for the past too, and a month with one
 * has no moves for that person. Someone counts once a week, in the department
 * they were in when it ended. With no move since, today's department stands.
 */
import { asc, isNotNull, eq } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { readPersonDepartments } from '@/lib/pulse/department-members';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/** A department's stored row for the week: `savedAt` is its computed_at. */
export interface StoredDepartmentRow { id: number; department: string; count: number; savedAt: number }

export interface SettledWeek {
  /** Department to its people in that week, whether or not they did any work. */
  members: Map<string, Set<string>>;
  /** Departments whose stored row holds work nobody known today accounts for: it can't be added up again. */
  keep: Set<string>;
  /** Stored rows whose people all count in another department that week. */
  remove: number[];
  /** Who belongs in a stored row now but was somewhere else when it was saved. */
  joined: Map<string, Set<string>>;
  /** Who was in a stored row when it was saved and counts in another department now. */
  left: Map<string, Set<string>>;
}

export interface PastDepartments {
  /** When the departments were read. Rows saved from them carry it, so a later change is told from an earlier one. */
  readAt: number;
  /**
   * `counts` is each person's work in the week (prompts or sessions), `stored`
   * the department rows it has now. A stored row is only lowered or removed
   * when everything it loses is accounted for. `resumed` is work a person may
   * have had in the week that has since moved to a later one. `complete` says
   * everyone's own stored figures are covered by the two, so work missing from
   * a department can only be somebody's who is now in another, or in none.
   * Rows saved before `ruleSince` put people in the department they had when
   * the row was saved, whatever the week. Rows saved before `recordsSince`
   * hold only people with a login account's department (someone with two, in both).
   */
  settle(
    week: { start: number; end: number }, counts: Map<string, number>, stored: StoredDepartmentRow[],
    opts?: { resumed?: Map<string, number>; complete?: boolean; ruleSince?: number; recordsSince?: number },
  ): SettledWeek;
  /** Everyone who is, or on record was, in the department. */
  everIn(department: string): string[];
  /** Whether the person counts in the department for a week ending then. */
  countsIn(id: string, department: string, end: number): boolean;
  /**
   * Whether the department's stored row for a week ending then is sure to hold
   * this person: they count in it, and nobody has put them there since.
   */
  surelyIn(id: string, department: string, end: number): boolean;
}

const monthOf = (at: number) => new Date(at * 1000).toISOString().slice(0, 7);

/** `from`: 'one' puts each person in one department, as Work Pulse does (lib/pulse/department-members.ts); 'both' in their login account's and their activity record's, as Developer Pulse does. */
export async function readPastDepartments(client: TypedClient, from: 'one' | 'both'): Promise<PastDepartments> {
  // Up to the second before: a change made in the second they are read may or may not be seen.
  const readAt = Math.floor(Date.now() / 1000) - 1;
  const { users: u, adminUsers: a, departmentHistory: h } = schema;
  const [accounts, records, one, history] = await Promise.all([
    client.select({ id: a.linked_cowork_user_id, department: a.department }).from(a).where(isNotNull(a.linked_cowork_user_id)),
    client.select({ id: u.id, department: u.department }).from(u).where(isNotNull(u.department)),
    from === 'one' ? readPersonDepartments(client) : Promise.resolve(new Map<string, string>()),
    client.select({ user: h.user_id, linked: a.linked_cowork_user_id, from: h.from_department, to: h.to_department, source: h.source, isMove: h.is_move, at: h.changed_at })
      .from(h).leftJoin(a, eq(a.id, h.admin_user_id)).orderBy(asc(h.changed_at)),
  ]);

  type Placement = Map<string, Set<string>>;
  const today: Placement = new Map();
  /** By login accounts alone: how rows saved before `recordsSince` were made. */
  const byLogin: Placement = new Map();
  const put = (into: Placement, id: string | null, department: string | null) => {
    if (!id || !department) return;
    if (!into.has(id)) into.set(id, new Set());
    into.get(id)!.add(department);
  };
  for (const r of accounts) put(byLogin, r.id, r.department);
  if (from === 'one') for (const [id, department] of one) put(today, id, department);
  else for (const r of [...accounts, ...records]) put(today, r.id, r.department);
  const hasLogin = new Set(accounts.map(r => r.id));
  const recordDepartment = new Map(records.map(r => [r.id, r.department]));

  type Change = (typeof history)[number];
  const changes = new Map<string, Change[]>();
  for (const c of history) {
    for (const id of new Set([c.user, c.linked])) {
      if (!id) continue;
      if (!changes.has(id)) changes.set(id, []);
      changes.get(id)!.push(c);
    }
  }
  const NOWHERE: Set<string> = new Set();
  /** The department on record at a moment. */
  const onRecord = (id: string, when: number, now = today): Set<string> => {
    const next = changes.get(id)?.find(c => c.at > when);
    return next ? new Set(next.from ? [next.from] : []) : now.get(id) ?? NOWHERE;
  };
  /** Where the rule puts someone for a week ending then, going by what was known at a moment. */
  const placed = (id: string, end: number, known: number, now = today): Set<string> => {
    const list = changes.get(id);
    if (!list) return now.get(id) ?? NOWHERE;
    const so = list.filter(c => c.at <= known);
    const byHand = new Set(so.filter(c => c.source === 'manual').map(c => monthOf(c.at)));
    // The first move after the week says where they were before it.
    const next = so.find(c => c.isMove === 1 && c.from && c.to && c.at >= end && !byHand.has(monthOf(c.at)));
    return next ? new Set([next.from!]) : onRecord(id, known, now);
  };

  return {
    readAt,
    everIn: department => [...new Set([...today.keys(), ...changes.keys()])].filter(id =>
      today.get(id)?.has(department) || changes.get(id)?.some(c => c.from === department || c.to === department)),

    countsIn: (id, department, end) => placed(id, end, readAt).has(department),

    surelyIn(id, department, end) {
      const next = changes.get(id)?.find(c => c.at >= end);
      return placed(id, end, readAt).has(department) && (!next || next.from === department);
    },

    settle({ end }, counts, stored, { resumed = new Map(), complete = false, ruleSince = 0, recordsSince = 0 } = {}) {
      const rows = new Map(stored.map(r => [r.department, r]));
      const members = new Map<string, Set<string>>(), joined = new Map<string, Set<string>>(), left = new Map<string, Set<string>>();
      const putIn = (m: Map<string, Set<string>>, d: string, id: string) => { if (!m.has(d)) m.set(d, new Set()); m.get(d)!.add(id); };
      const total = new Map<string, number>();     // work of its people now
      const accounted = new Map<string, number>(); // work in the stored row whose owner is known
      const possible = new Map<string, number>();  // work the stored row may hold: its owner has no login account now
      const unsure = new Set<string>();            // departments the record of somebody with none today names
      let nobodyAdrift = true;                     // no work in the week is of somebody in no department
      const add = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
      const rule = (r: StoredDepartmentRow) => (r.savedAt < recordsSince ? byLogin : today);
      const inRow = (id: string, r: StoredDepartmentRow) =>
        (r.savedAt < ruleSince ? onRecord(id, r.savedAt, rule(r)) : placed(id, end, r.savedAt, rule(r))).has(r.department);
      for (const id of new Set([...today.keys(), ...changes.keys(), ...counts.keys(), ...resumed.keys()])) {
        const n = counts.get(id) ?? 0;
        const all = n + (resumed.get(id) ?? 0);
        const at = placed(id, end, readAt);
        for (const d of at) {
          putIn(members, d, id);
          add(total, d, n);
          const r = rows.get(d);
          if (!r) continue;
          if (inRow(id, r)) add(accounted, d, all);
          // A row from login accounts alone holds them only if their account has been deleted since.
          else if (r.savedAt < recordsSince && !hasLogin.has(id)) add(possible, d, all);
          else putIn(joined, d, id);
        }
        if (all === 0) continue;
        if (at.size === 0) {
          nobodyAdrift = false;
          const d = recordDepartment.get(id);
          if (d) unsure.add(d);
          continue;
        }
        for (const d of new Set([...(changes.get(id) ?? []).flatMap(c => [c.from, c.to]), ...(byLogin.get(id) ?? [])])) {
          const r = d && !at.has(d) ? rows.get(d) : undefined;
          if (r && inRow(id, r)) { add(accounted, r.department, all); putIn(left, r.department, id); }
        }
      }
      const keep = new Set<string>();
      const remove: number[] = [];
      for (const r of stored) {
        if (r.count === 0) continue;
        const explained = (complete && nobodyAdrift) || (!unsure.has(r.department) && r.count <= (accounted.get(r.department) ?? 0) + (possible.get(r.department) ?? 0));
        if (!explained) keep.add(r.department);
        else if (!total.get(r.department)) remove.push(r.id);
      }
      return { members, keep, remove, joined, left };
    },
  };
}
