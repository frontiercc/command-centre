// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Which department each person counts in, one rule for every Work Pulse figure:
 * their login account's department when it has one, else the one on their
 * activity record. Everyone counts in one department at most; with two login
 * accounts, the oldest that names a department stands. A department only the
 * person's own computer has named still counts here: it opens nothing
 * (lib/auth/roles.ts), but their work is somebody's in that team.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';

type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/** SELECT of every person with a department: `id` (users.id) and `department`. */
export function personDepartmentsSql(): SQL {
  return sql`
    SELECT p.id, p.department FROM (
      SELECT pu.id, COALESCE(login.department, NULLIF(pu.department, '')) AS department
      FROM users pu
      LEFT JOIN (
        SELECT DISTINCT ON (linked_cowork_user_id) linked_cowork_user_id AS id, department
        FROM admin_users
        WHERE linked_cowork_user_id IS NOT NULL AND department <> ''
        ORDER BY linked_cowork_user_id, created_at, admin_users.id
      ) login ON login.id = pu.id
    ) p WHERE p.department IS NOT NULL`;
}

/**
 * Joins each person's login account as `au` (display_name, department), one row
 * a person: with two accounts, the oldest that names a department.
 */
export function loginJoinSql(userId: SQL): SQL {
  return sql`LEFT JOIN (
      SELECT DISTINCT ON (linked_cowork_user_id) linked_cowork_user_id, display_name, department
      FROM admin_users
      WHERE linked_cowork_user_id IS NOT NULL
      ORDER BY linked_cowork_user_id, (COALESCE(department, '') = ''), created_at, id
    ) au ON au.linked_cowork_user_id = ${userId}`;
}

/** SELECT of the ids of a department's people, for an IN (...). */
export function departmentMembersSql(department: string): SQL {
  return sql`SELECT d.id FROM (${personDepartmentsSql()}) d WHERE d.department = ${department}`;
}

/**
 * SELECT of the ids of a department's people whom a contributor in it is not
 * shown by name, for an IN (...): someone with a login account that names no
 * department beside the one that does, whose activity record is not in the
 * department either. Their page refuses a contributor too
 * (lib/auth/colleague-department.ts). They still count in every figure.
 */
export function unnamedToColleaguesSql(department: string): SQL {
  return sql`SELECT m.id FROM users m
    WHERE m.id IN (${departmentMembersSql(department)}) AND m.department IS DISTINCT FROM ${department}
      AND EXISTS (SELECT 1 FROM admin_users a WHERE a.linked_cowork_user_id = m.id AND COALESCE(a.department, '') = '')`;
}

/** The same people, by id, leaving out the viewer themself. */
export async function unnamedToColleagues(client: TypedClient, department: string, viewerId: string | null): Promise<Set<string>> {
  const rows = await rawAll<{ id: string }>(client, unnamedToColleaguesSql(department));
  return new Set(rows.map(r => r.id).filter(id => id !== viewerId));
}

/** The ids of a department's people. */
export async function departmentMemberIds(client: TypedClient, department: string): Promise<string[]> {
  return (await rawAll<{ id: string }>(client, departmentMembersSql(department))).map(r => r.id);
}

/** One person's department, or null. */
export async function personDepartment(client: TypedClient, userId: string): Promise<string | null> {
  const rows = await rawAll<{ department: string }>(client, sql`SELECT d.department FROM (${personDepartmentsSql()}) d WHERE d.id = ${userId}`);
  return rows[0]?.department ?? null;
}

/** Each person's department, for these people or everyone. Nobody without one is in it. */
export async function readPersonDepartments(client: TypedClient, userIds?: string[]): Promise<Map<string, string>> {
  if (userIds?.length === 0) return new Map();
  const rows = await rawAll<{ id: string; department: string }>(client, userIds
    ? sql`SELECT d.id, d.department FROM (${personDepartmentsSql()}) d WHERE d.id = ANY(${sql.param(userIds)}::text[])`
    : personDepartmentsSql());
  return new Map(rows.map(r => [r.id, r.department]));
}

/** Every department with somebody in it, and its people. */
export async function readDepartmentMembers(client: TypedClient): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const [id, department] of await readPersonDepartments(client)) {
    if (!out.has(department)) out.set(department, []);
    out.get(department)!.push(id);
  }
  return out;
}
