// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Saying whose role changes, and from what to what, before a department or its role is saved.
// Client-safe: Admin → Roles, Access & Keys and User Insights use the same words.
import { BASE_ROLE_NAMES, isBaseRole, type RolePages } from '@/lib/auth/nav-catalogue';
import { departmentKey } from '@/lib/directory/department-rules';

/** People whose role would change, by the names of the roles. */
export interface RoleChange { from: string; to: string; people: number }

/** The pairs that differ, counted, most people first. */
export function countRoleChanges(pairs: ReadonlyArray<{ from: string; to: string }>): RoleChange[] {
  const out = new Map<string, RoleChange>();
  for (const { from, to } of pairs) {
    if (from === to) continue;
    const key = `${from}\u0000${to}`;
    const row = out.get(key) ?? { from, to, people: 0 };
    row.people += 1;
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => b.people - a.people || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

export const roleChangeTotal = (changes: readonly RoleChange[]): number => changes.reduce((n, c) => n + c.people, 0);

const people = (n: number) => `${n.toLocaleString('en-GB')} ${n === 1 ? 'person' : 'people'}`;

/** "2 from Pulse to Manager, 1 from Viewer to Manager" */
export function roleChangeList(changes: readonly RoleChange[]): string {
  return changes.map(c => `${c.people.toLocaleString('en-GB')} from ${c.from} to ${c.to}`).join(', ');
}

/** The question asked before a department is given a role, or loses it (`roleName` null). */
export function departmentRoleQuestion(q: { department: string; roleName: string | null; changes: readonly RoleChange[]; unconfirmed: number }): string {
  const n = roleChangeTotal(q.changes);
  const lines = [
    q.roleName ? `Give ${q.department} the role ${q.roleName}?` : `Remove the role ${q.department} has?`,
    n === 0 ? "Nobody's role changes now." : `${people(n)} will change role now: ${roleChangeList(q.changes)}.`,
  ];
  if (q.roleName && q.unconfirmed > 0) {
    lines.push(`${people(q.unconfirmed)} in ${q.department} ${q.unconfirmed === 1 ? 'has' : 'have'} a department nobody has confirmed. They get nothing from it until it is confirmed on Admin → Access & Keys.`);
  }
  return lines.join('\n\n');
}

/** The question asked before several departments are confirmed at once. */
export function confirmDepartmentsQuestion(count: number, changes: readonly RoleChange[]): string {
  const n = roleChangeTotal(changes);
  return `Confirm the departments of ${people(count)}?\n\nIt opens each person's own department to them, on the pages their role has.\n\n${n === 0 ? "Nobody's role changes." : `${people(n)} will change role: ${roleChangeList(changes)}.`}`;
}

/** What GET /api/admin/roles says about departments and their roles. */
export interface DepartmentRoleLookup {
  roles: ReadonlyArray<{ key: string; name: string } & RolePages>;
  departmentRoles: Readonly<Record<string, string>>;
}

export interface RoleAccount { role: string; roleChoice?: string; roleName?: string }

const follows = (a: RoleAccount) => a.role !== 'admin' && a.roleChoice === 'department';

function departmentRole(department: string, lookup: DepartmentRoleLookup): { key: string; name: string } | null {
  const key = Object.entries(lookup.departmentRoles).find(([d]) => departmentKey(d) === departmentKey(department))?.[1];
  return lookup.roles.find(r => r.key === key) ?? null;
}
const departmentRoleName = (department: string, lookup: DepartmentRoleLookup) => departmentRole(department, lookup)?.name ?? null;

/** The key of the role an account has once `department` is theirs and confirmed. */
export function roleKeyInDepartment(account: RoleAccount, department: string, lookup: DepartmentRoleLookup): string {
  if (follows(account)) return departmentRole(department, lookup)?.key ?? account.role;
  return account.roleChoice ?? account.role;
}

/** The role an account that follows its department has once `department` is theirs and confirmed; null when it does not follow one. */
export function roleInDepartment(account: RoleAccount, department: string, lookup: DepartmentRoleLookup): string | null {
  if (!follows(account)) return null;
  return departmentRoleName(department, lookup)
    ?? lookup.roles.find(r => r.key === account.role)?.name
    ?? (isBaseRole(account.role) ? BASE_ROLE_NAMES[account.role] : account.role);
}

/** What `department` does to an account's role, in a sentence; null when there is nothing to say. `lookup` is null when the roles did not load. */
export function departmentRoleNote(account: RoleAccount, department: string, lookup: DepartmentRoleLookup | null): string | null {
  if (!lookup) return follows(account) ? 'Their role follows their department, so it can change with it.' : null;
  const to = roleInDepartment(account, department, lookup);
  if (to === null) {
    const role = department ? departmentRoleName(department, lookup) : null;
    return role && account.role !== 'admin' ? `${department} has the role ${role}. They have a role of their own, so theirs stays ${account.roleName ?? 'as it is'}.` : null;
  }
  if (to !== account.roleName) return `Their role follows their department, so it changes from ${account.roleName ?? 'their current one'} to ${to}.`;
  return department && departmentRoleName(department, lookup) ? `Their role follows their department, so it stays ${to}.` : null;
}
