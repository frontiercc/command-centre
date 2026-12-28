// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Editable roles (migration 0075). Server-only.
 *
 * A role starts from one of the six built-in roles (its `base`) and behaves
 * like it on that role's own pages: the base is what every existing check reads
 * as session.role. Its `off` list switches pages off and its `extra` list adds
 * pages the base does not have, which work as they do for a Manager
 * (lib/auth/nav-catalogue.ts, lib/auth/nav-access.ts grantPage). The built-in
 * roles are rows too, so they can be edited; Admin is locked.
 *
 * An account's role: its own role (admin_users.role, or a custom role built on
 * it in admin_users.custom_role), unless it follows its department
 * (role_from_department = 1) and the department has a role. Admins never
 * follow a department, and a department's role is never Admin.
 *
 * Role definitions are read on every signed-in request, so they are cached for
 * ROLE_CACHE_MS. A change made on this instance applies at once; other
 * instances pick it up within that time.
 */
import { randomBytes } from 'crypto';
import { and, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { departmentKey, tidyDepartment } from '@/lib/directory/department-rules';
import { countRoleChanges, type RoleChange } from './role-changes';
import {
  BASE_ROLE_NAMES, NAV_PAGES, isBaseRole, pagesForBase, rolePages,
  type BaseRole, type RoleAccess,
} from './nav-catalogue';

export const ROLE_CACHE_MS = 30_000;

export interface RoleDef {
  key: string;
  name: string;
  base: BaseRole;
  builtIn: boolean;
  off: string[];
  extra: string[];
}

interface Loaded {
  at: number;
  roles: Map<string, RoleDef>;
  /** By departmentKey, so capitals and spacing never matter. */
  departments: Map<string, string>;
}

let cache: Loaded | null = null;
/** Moves on with every change, so a read that began before one is never kept after it. */
let generation = 0;

export function invalidateRoleCache(): void {
  cache = null;
  generation++;
}

/** Only pages the starting role reaches can be switched off; anything else is dropped. */
export function cleanOff(base: BaseRole, off: unknown): string[] {
  if (!Array.isArray(off)) return [];
  const allowed = new Set(pagesForBase(base).map(p => p.key));
  return [...new Set(off.filter((k): k is string => typeof k === 'string' && allowed.has(k)))].sort();
}

/** Only pages the starting role does not reach can be added; anything else is dropped. */
export function cleanExtra(base: BaseRole, extra: unknown): string[] {
  if (!Array.isArray(extra) || base === 'admin') return [];
  const own = new Set(pagesForBase(base).map(p => p.key));
  const all = new Set(NAV_PAGES.map(p => p.key));
  return [...new Set(extra.filter((k): k is string => typeof k === 'string' && all.has(k) && !own.has(k)))].sort();
}

/** departmentKey in SQL: spacing collapsed, capitals ignored. */
const sqlDepartmentKey = (col: SQL) => sql`lower(btrim(regexp_replace(coalesce(${col}, ''), '\\s+', ' ', 'g')))`;

function builtInDefault(base: BaseRole): RoleDef {
  return { key: base, name: BASE_ROLE_NAMES[base], base, builtIn: true, off: [], extra: [] };
}

async function load(): Promise<Loaded> {
  if (cache && Date.now() - cache.at < ROLE_CACHE_MS) return cache;
  const began = generation;
  const db = await getTypedClient();
  const [roleRows, deptRows] = await Promise.all([
    db.select().from(schema.roles),
    db.select().from(schema.departmentRoles),
  ]);
  const roles = new Map<string, RoleDef>();
  for (const r of roleRows) {
    if (!isBaseRole(r.base)) continue;
    roles.set(r.key, {
      key: r.key,
      name: r.name,
      base: r.base,
      builtIn: Number(r.built_in) === 1,
      // Admin is locked to everything, whatever is stored.
      off: r.base === 'admin' ? [] : cleanOff(r.base, r.nav_off),
      extra: r.base === 'admin' ? [] : cleanExtra(r.base, r.nav_extra),
    });
  }
  const departments = new Map<string, string>();
  for (const d of deptRows) departments.set(departmentKey(d.department), d.role_key);
  const loaded = { at: Date.now(), roles, departments };
  if (began === generation) cache = loaded;
  return loaded;
}

export interface AccountRoleFields {
  role: string;
  custom_role?: string | null;
  role_from_department?: number | null;
  department?: string | null;
  /** Required, so no loader can leave it out: 'telemetry' is a department nobody has confirmed. */
  department_source: string | null;
}

/** A department only the person's own computer has sent: it gives them no role and opens no department until the directory or an admin confirms it. */
export function departmentUnconfirmed(user: AccountRoleFields): boolean {
  return user.role !== 'admin' && !!user.department && user.department_source === 'telemetry';
}

/** An admin confirms the department telemetry sent. NULL, not 'manual', so the directory sync can still correct it. */
export async function confirmDepartment(userId: string): Promise<void> {
  const db = await getTypedClient();
  const [account] = await db.update(schema.adminUsers)
    .set({ department_source: sql`NULLIF(${schema.adminUsers.department_source}, 'telemetry')` })
    .where(eq(schema.adminUsers.id, userId))
    .returning({ person: schema.adminUsers.linked_cowork_user_id, department: schema.adminUsers.department });
  // The activity record too, when it holds the same department.
  if (account?.person && account.department) {
    await db.update(schema.users)
      .set({ department_source: sql`NULLIF(${schema.users.department_source}, 'telemetry')` })
      .where(and(eq(schema.users.id, account.person), eq(schema.users.department, account.department)));
  }
}

/**
 * The role an account has right now. `base` is what session.role becomes.
 * An account whose stored role is not one of the six gets no access (base
 * left as stored, so every check refuses it), as before.
 */
export async function resolveAccess(user: AccountRoleFields): Promise<RoleAccess> {
  if (!isBaseRole(user.role)) {
    return { key: user.role, name: user.role, base: user.role as BaseRole, off: [], extra: [], pages: [] };
  }
  if (user.role === 'admin') return { key: 'admin', name: BASE_ROLE_NAMES.admin, base: 'admin', off: [], extra: [], pages: rolePages('admin') };
  return accessIn(user, user.role, await load());
}

/** resolveAccess for an account that is not an admin, against these roles and department roles. */
function accessIn(user: AccountRoleFields, role: BaseRole, { roles, departments }: Pick<Loaded, 'roles' | 'departments'>): RoleAccess {
  const own = (user.custom_role && roles.get(user.custom_role)) || roles.get(role) || builtInDefault(role);
  let def = own;
  if (Number(user.role_from_department) === 1 && user.department && !departmentUnconfirmed(user)) {
    const fromDept = departments.get(departmentKey(user.department));
    const deptDef = fromDept ? roles.get(fromDept) : undefined;
    if (deptDef && deptDef.base !== 'admin') def = deptDef;
  }
  // A role is never Admin unless the account itself is.
  if (def.base === 'admin') def = roles.get(role) || builtInDefault(role);
  return { key: def.key, name: def.name, base: def.base, off: def.off, extra: def.extra, pages: rolePages(def.base, def.off, def.extra) };
}

// ─── Reads for the Roles page ────────────────────────────────────────────────

export interface RoleSummary extends RoleDef {
  /** Accounts that have this role now, directly or through their department. */
  people: number;
  /** Departments whose role this is. */
  departments: string[];
}

export async function listRoles(): Promise<RoleSummary[]> {
  invalidateRoleCache();
  const { roles } = await load();
  const db = await getTypedClient();
  // Same rule as resolveAccess: an account following its department takes the
  // department's role when there is one and the department is confirmed.
  const counts = await db.execute(sql`
    SELECT CASE
             WHEN au.role <> 'admin' AND au.role_from_department = 1 AND au.department_source IS DISTINCT FROM 'telemetry'
              AND dr.role_key IS NOT NULL THEN dr.role_key
             ELSE COALESCE(au.custom_role, au.role)
           END AS key,
           count(*) AS n
    FROM admin_users au
    LEFT JOIN department_roles dr ON ${sqlDepartmentKey(sql`dr.department`)} = ${sqlDepartmentKey(sql`au.department`)}
    GROUP BY 1
  `);
  const byKey = new Map((counts.rows as Array<{ key: string; n: number | string }>).map(c => [c.key, Number(c.n)]));
  const deptsByRole = new Map<string, string[]>();
  for (const [dept, key] of Object.entries(await listDepartmentRoles())) deptsByRole.set(key, [...(deptsByRole.get(key) ?? []), dept].sort());
  const order: string[] = ['admin', 'manager', 'viewer', 'pulse', 'cowork', 'code'];
  return [...roles.values()]
    .sort((a, b) => {
      const ai = order.indexOf(a.key), bi = order.indexOf(b.key);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      return a.name.localeCompare(b.name);
    })
    .map(r => ({ ...r, people: byKey.get(r.key) ?? 0, departments: deptsByRole.get(r.key) ?? [] }));
}

export async function getRole(key: string): Promise<RoleDef | null> {
  invalidateRoleCache();
  return (await load()).roles.get(key) ?? null;
}

/** Every department name in use, for the department roles list. */
export async function listDepartments(): Promise<string[]> {
  const db = await getTypedClient();
  const rows = await db.execute(sql`
    SELECT DISTINCT d FROM (
      SELECT btrim(department) AS d FROM admin_users WHERE department IS NOT NULL
      UNION SELECT btrim(department) AS d FROM users WHERE department IS NOT NULL
      UNION SELECT department AS d FROM department_roles
    ) x WHERE d <> '' ORDER BY d
  `);
  // One line per department, however its name was typed.
  const byKey = new Map<string, string>();
  for (const { d } of rows.rows as Array<{ d: string }>) if (!byKey.has(departmentKey(d))) byKey.set(departmentKey(d), tidyDepartment(d));
  return [...byKey.values()].sort((a, b) => a.localeCompare(b));
}

export async function listDepartmentRoles(): Promise<Record<string, string>> {
  invalidateRoleCache();
  const { departments } = await load();
  return Object.fromEntries((await listDepartments()).flatMap(d => {
    const role = departments.get(departmentKey(d));
    return role ? [[d, role]] : [];
  }));
}

// ─── Writes ──────────────────────────────────────────────────────────────────

/** A refusal with fixed wording, written for the admin who caused it. */
export class RoleError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
  }

  /** The JSON body to send: the code and the fixed wording above, never anything else. */
  responseBody(): { error: string; message: string } {
    return { error: this.code, message: this.message };
  }
}

const MAX_NAME = 60;

function cleanName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!n) throw new RoleError('name_required', 'Give the role a name.');
  if (n.length > MAX_NAME) throw new RoleError('name_too_long', `Keep the name to ${MAX_NAME} characters.`);
  return n;
}

async function nameTaken(name: string, exceptKey?: string): Promise<boolean> {
  const db = await getTypedClient();
  const rows = await db.select({ key: schema.roles.key }).from(schema.roles)
    .where(sql`lower(${schema.roles.name}) = lower(${name})`);
  return rows.some(r => r.key !== exceptKey);
}

export async function createRole(input: { name: unknown; base: unknown; off?: unknown; extra?: unknown }): Promise<RoleDef> {
  const name = cleanName(input.name);
  if (!isBaseRole(input.base) || input.base === 'admin') {
    throw new RoleError('invalid_base', 'A new role starts from Manager, Viewer, Pulse, Work Pulse or Developer Pulse.');
  }
  if (await nameTaken(name)) throw new RoleError('name_taken', 'A role with that name already exists.', 409);
  const key = `r_${randomBytes(6).toString('hex')}`;
  const off = cleanOff(input.base, input.off);
  const extra = cleanExtra(input.base, input.extra);
  const db = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  await db.insert(schema.roles).values({ key, name, base: input.base, built_in: 0, nav_off: off, nav_extra: extra, created_at: nowS, updated_at: nowS });
  invalidateRoleCache();
  return { key, name, base: input.base, builtIn: false, off, extra };
}

export async function updateRole(key: string, input: { name?: unknown; off?: unknown; extra?: unknown }): Promise<RoleDef> {
  const role = await getRole(key);
  if (!role) throw new RoleError('not_found', 'Role not found.', 404);
  if (role.base === 'admin') throw new RoleError('locked', 'Admin always has every page.', 400);
  const patch: { name?: string; nav_off?: string[]; nav_extra?: string[]; updated_at: number } = { updated_at: Math.floor(Date.now() / 1000) };
  if (input.name !== undefined) {
    if (role.builtIn) throw new RoleError('locked_name', 'The built-in roles keep their names.');
    const name = cleanName(input.name);
    if (await nameTaken(name, key)) throw new RoleError('name_taken', 'A role with that name already exists.', 409);
    patch.name = name;
  }
  if (input.off !== undefined) patch.nav_off = cleanOff(role.base, input.off);
  if (input.extra !== undefined) patch.nav_extra = cleanExtra(role.base, input.extra);
  const db = await getTypedClient();
  await db.update(schema.roles).set(patch).where(eq(schema.roles.key, key));
  invalidateRoleCache();
  return { ...role, name: patch.name ?? role.name, off: patch.nav_off ?? role.off, extra: patch.nav_extra ?? role.extra };
}

/** Deletes a custom role. Its people return to its starting role; departments using it lose their role. */
export async function deleteRole(key: string): Promise<void> {
  const role = await getRole(key);
  if (!role) throw new RoleError('not_found', 'Role not found.', 404);
  if (role.builtIn) throw new RoleError('locked', 'The built-in roles cannot be deleted.');
  const db = await getTypedClient();
  // admin_users.role already holds the starting role; the foreign keys clear
  // custom_role and the department rows.
  await db.delete(schema.roles).where(eq(schema.roles.key, key));
  invalidateRoleCache();
}

function departmentName(department: unknown): string {
  const dept = tidyDepartment(typeof department === 'string' ? department : '');
  if (!dept) throw new RoleError('department_required', 'Pick a department.');
  return dept;
}

/** A role a department can be given. */
async function roleForDepartment(roleKey: unknown): Promise<RoleDef> {
  if (typeof roleKey !== 'string') throw new RoleError('invalid_role', 'Pick a role.');
  const role = await getRole(roleKey);
  if (!role) throw new RoleError('invalid_role', 'Pick a role.');
  if (role.base === 'admin') throw new RoleError('admin_department', 'A department cannot be given Admin.');
  return role;
}

/**
 * What setDepartmentRole would do, writing nothing: the people whose role would change, from what
 * to what, and how many follow the department without it being confirmed, so get nothing from it.
 */
export async function departmentRoleImpact(department: unknown, roleKey: unknown): Promise<{ changes: RoleChange[]; unconfirmed: number }> {
  const key = departmentKey(departmentName(department));
  const next = roleKey === null || roleKey === '' ? null : (await roleForDepartment(roleKey)).key;
  invalidateRoleCache();
  const now = await load();
  const departments = new Map(now.departments);
  if (next) departments.set(key, next); else departments.delete(key);
  const db = await getTypedClient();
  const a = schema.adminUsers;
  const accounts = (await db.select({
    role: a.role, custom_role: a.custom_role, role_from_department: a.role_from_department,
    department: a.department, department_source: a.department_source,
  }).from(a).where(and(ne(a.role, 'admin'), eq(a.role_from_department, 1), isNotNull(a.department))))
    .filter(u => departmentKey(u.department) === key);
  const pairs = accounts.flatMap(u => (isBaseRole(u.role)
    ? [{ from: accessIn(u, u.role, now).name, to: accessIn(u, u.role, { roles: now.roles, departments }).name }]
    : []));
  return { changes: countRoleChanges(pairs), unconfirmed: accounts.filter(departmentUnconfirmed).length };
}

/** Sets or clears (null) a department's role. */
export async function setDepartmentRole(department: unknown, roleKey: unknown): Promise<void> {
  const dept = departmentName(department);
  const sameDepartment = sql`${sqlDepartmentKey(sql`${schema.departmentRoles.department}`)} = ${departmentKey(dept)}`;
  const db = await getTypedClient();
  if (roleKey === null || roleKey === '') {
    await db.delete(schema.departmentRoles).where(sameDepartment);
    invalidateRoleCache();
    return;
  }
  const role = await roleForDepartment(roleKey);
  const nowS = Math.floor(Date.now() / 1000);
  await db.transaction(async tx => {
    // One role per department, under whichever spelling it was last saved.
    await tx.delete(schema.departmentRoles).where(sameDepartment);
    await tx.insert(schema.departmentRoles).values({ department: dept, role_key: role.key, updated_at: nowS })
      .onConflictDoUpdate({ target: schema.departmentRoles.department, set: { role_key: role.key, updated_at: nowS } });
  });
  invalidateRoleCache();
}

/**
 * Gives an account a role: a built-in key, a custom role's key, or
 * FOLLOW_DEPARTMENT. Returns the starting role stored in admin_users.role.
 */
export const FOLLOW_DEPARTMENT = 'department';

export async function setAccountRole(userId: string, choice: unknown): Promise<BaseRole> {
  if (typeof choice !== 'string' || !choice) throw new RoleError('invalid_role', 'Pick a role.');
  const db = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  let role: BaseRole;
  let custom: string | null = null;
  let follow = 0;
  if (choice === FOLLOW_DEPARTMENT) {
    // Without a department role, today's default applies.
    role = 'pulse';
    follow = 1;
  } else if (isBaseRole(choice)) {
    role = choice;
  } else {
    const def = await getRole(choice);
    if (!def || def.builtIn) throw new RoleError('invalid_role', 'Pick a role.');
    role = def.base;
    custom = def.key;
  }
  await db.update(schema.adminUsers)
    .set({ role, custom_role: custom, role_from_department: follow, updated_at: nowS })
    .where(eq(schema.adminUsers.id, userId));
  return role;
}

/** The choice an account's role picker shows: its custom role, its built-in role, or following its department. */
export function roleChoiceOf(user: AccountRoleFields): string {
  if (user.role !== 'admin' && Number(user.role_from_department) === 1) return FOLLOW_DEPARTMENT;
  return user.custom_role || user.role;
}
