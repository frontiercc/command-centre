// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What a department opens for a role, in the same words on Add user, Set dept and User Insights.
// Client-safe. Worked out from the role's own pages (Admin → Roles), so an edited role is described
// as it is.
import { BASE_ROLE_NAMES, PROMPT_TEXT, asManager, baseReaches, promptTextPages, rolePages, type RolePages } from './nav-catalogue';
import { departmentRoleNote, roleKeyInDepartment, roleInDepartment, type DepartmentRoleLookup, type RoleAccount } from './role-changes';
import { accountsToChange, type DepartmentAccount } from '@/lib/directory/department-accounts';
import { tidyDepartment } from '@/lib/directory/department-rules';

const list = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);

/** What a Manager sees for their own department only, of the pages this role has as a Manager does. */
function ownDepartmentOnly(role: RolePages): string[] {
  const has = (...keys: string[]) => keys.some(k => asManager(role, k));
  return [
    has('pulse.sowhat', 'code.sowhat') && 'So What',
    has('pulse.coaching', 'code.coaching') && 'Team Coaching',
    has('audit') && 'the Audit Log',
    has('boardpack') && 'the board pack',
    rolePages(role.base, role.off, role.extra).includes(PROMPT_TEXT) && promptTextPages(role).length > 0 && "people's prompts",
  ].filter((x): x is string => !!x);
}

/** The Pulses where this role sees its colleagues, and only them. */
function colleaguesOn(role: RolePages): string[] {
  if (!['pulse', 'cowork', 'code'].includes(role.base)) return [];
  const own = (...keys: string[]) => keys.some(k => baseReaches(role.base, k) && !role.off.includes(k));
  return [own('pulse.users', 'pulse.dept') && 'Work Pulse', own('code.users', 'code.dept') && 'Developer Pulse'].filter((x): x is string => !!x);
}

function describe(role: RolePages, department: string): string {
  if (role.base === 'admin') return 'Admins see every department, whatever theirs is. It only decides which department their own work counts in.';
  const pages = ownDepartmentOnly(role);
  const pulses = colleaguesOn(role);
  const many = (items: string[]) => items.length > 1 || items[0] === "people's prompts";
  const said = department
    ? [pulses.length > 0 && `It shows them their colleagues' work in ${department} on ${list(pulses)}.`, pages.length > 0 && `It opens ${list(pages)} for ${department} only.`]
    : [pulses.length > 0 && `Without a department, ${list(pulses)} ${many(pulses) ? 'show' : 'shows'} only their own work.`, pages.length > 0 && `Without a department, ${list(pages)} ${many(pages) ? 'show' : 'shows'} nothing.`];
  return said.filter(Boolean).join(' ') || "It doesn't change what they can see, only which department their own work counts in.";
}

/** What `department` ('' for none) opens for an account, with the role it would have there. */
export function departmentAccessNote(account: RoleAccount, department: string, lookup: DepartmentRoleLookup | null): string {
  if (account.role === 'admin') return describe({ base: 'admin', off: [], extra: [] }, department);
  const role = lookup?.roles.find(r => r.key === roleKeyInDepartment(account, department, lookup));
  return role ? describe(role, department) : 'What they can see can change with their department.';
}

/** Whether Add user offers a department for this role: a Viewer's matters only once Admin → Roles gives it a page that depends on one. */
export function asksForDepartment(role: string, lookup: DepartmentRoleLookup | null): boolean {
  if (role === 'admin') return false;
  if (role !== 'viewer') return true;
  const viewer = lookup?.roles.find(r => r.key === 'viewer');
  return !!viewer && ownDepartmentOnly(viewer).length > 0;
}

/** The line under Add user's department, for the role chosen there. */
export function newUserDepartmentHint(role: string, department: string, lookup: DepartmentRoleLookup | null): string {
  if (role !== 'department') return departmentAccessNote({ role, roleChoice: role }, department, lookup);
  const account = { role: 'pulse', roleChoice: 'department' };
  if (!department) return `They start with ${BASE_ROLE_NAMES.pulse} until they have a department that has a role.`;
  if (!lookup) return 'Gives them the role this department has, if it has one.';
  return `Gives them the role ${roleInDepartment(account, department, lookup)}. ${departmentAccessNote(account, department, lookup)}`;
}

/** A sign-in account as User Insights reads it. */
export type PersonAccount = DepartmentAccount & RoleAccount & { email: string; departmentUnconfirmed?: boolean };

/** What an account's own department is and does, for when it differs from the activity record's. */
export function accountDepartmentNote(account: PersonAccount, lookup: DepartmentRoleLookup | null): string {
  const has = tidyDepartment(account.department);
  return `Their sign-in account has ${has || 'no department'}. ${account.departmentUnconfirmed
    ? 'Only their own computer has named it, so it opens nothing until it is confirmed.'
    : departmentAccessNote(account, has, lookup)}`;
}

/**
 * What saving `department` for a person does to their sign-in accounts, a sentence or more for each
 * one it changes or confirms. `who` starts it: "Saving also" beside a Save button, "It" in a question.
 */
export function departmentSaveNotes(accounts: readonly PersonAccount[], department: string, lookup: DepartmentRoleLookup | null, who: 'Saving also' | 'It'): string[] {
  const to = tidyDepartment(department);
  return accountsToChange(accounts).flatMap(a => {
    const from = tidyDepartment(a.department);
    if (from === to && !a.departmentUnconfirmed) return [];
    const account = `their sign-in account${accounts.length > 1 ? ` ${a.email}` : ''}`;
    const does = from === to
      ? `${who} confirms ${to} on ${account}, where only their own computer had named it.`
      : `${who} changes ${account} from ${from || 'no department'} to ${to || 'no department'}.`;
    return [[does, departmentRoleNote(a, to, lookup), departmentAccessNote(a, to, lookup)].filter(Boolean).join(' ')];
  });
}

/** What setting an account's department does to the person's other accounts that name one: they change with it. */
export function otherAccountsNotes(others: readonly PersonAccount[], department: string, lookup: DepartmentRoleLookup | null): string[] {
  const to = tidyDepartment(department);
  return others.filter(a => tidyDepartment(a.department) && tidyDepartment(a.department) !== to)
    .map(a => [`Saving also changes their other account, ${a.email}, from ${tidyDepartment(a.department)} to ${to || 'no department'}.`, departmentRoleNote(a, to, lookup), departmentAccessNote(a, to, lookup)].filter(Boolean).join(' '));
}

/** Said when a typed department was saved in the spelling already in use; null when it was saved as typed. */
export function savedSpelling(typed: string, saved: string | null | undefined): string | null {
  return saved && tidyDepartment(typed) !== saved ? `Saved as ${saved}, the spelling already in use` : null;
}
