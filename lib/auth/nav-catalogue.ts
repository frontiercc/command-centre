// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The pages a role can be given, one per sidebar item, and which starting role
// reaches each one. Client-safe: the sidebar, the page guard and the Roles page
// read it, and so does the server (lib/auth/nav-access.ts).
//
// A role starts from one of the built-in roles and behaves like it on that
// role's own pages (`bases` below): same data scope, same actions. Any page
// can be switched off (`off`), and any other page can be added (`extra`). An
// added page works as it does for a Manager: whole-organisation figures and a
// Manager's actions there (lib/auth/nav-access.ts grantPage). An added My Pulse
// or My Developer Pulse is the person's own page only (personPage). Prompt text is
// its own tick, and prompts stay limited to the person's department.
//
// Admin is locked to everything. Every Admin page except Work Pulse and Developer
// Pulse stays admin-only: whoever can edit roles or accounts can give themselves anything.
// Ask the data stays admin-only too: one answer can draw on every page.

export type BaseRole = 'admin' | 'manager' | 'viewer' | 'pulse' | 'cowork' | 'code';

export const BASE_ROLES: readonly BaseRole[] = ['admin', 'manager', 'viewer', 'pulse', 'cowork', 'code'];

/** The built-in roles' names, as the account editor has always shown them. */
export const BASE_ROLE_NAMES: Record<BaseRole, string> = {
  admin: 'Admin',
  manager: 'Manager',
  viewer: 'Viewer',
  pulse: 'Pulse (Work and Developer)',
  cowork: 'Work Pulse',
  code: 'Developer Pulse',
};

export function isBaseRole(value: unknown): value is BaseRole {
  return typeof value === 'string' && (BASE_ROLES as readonly string[]).includes(value);
}

const CORE: readonly BaseRole[] = ['admin', 'manager', 'viewer'];
const ADMIN_MANAGER: readonly BaseRole[] = ['admin', 'manager'];
const WORK: readonly BaseRole[] = ['admin', 'manager', 'viewer', 'cowork', 'pulse'];
const DEV: readonly BaseRole[] = ['admin', 'manager', 'viewer', 'code', 'pulse'];

export interface NavPage {
  key: string;
  label: string;
  /** The sidebar group it sits in, for the Roles page. */
  group: string;
  /** The page's path. Absent for the prompt text tick, which is not a page. */
  href?: string;
  /** Match only the exact path, not the pages under it. */
  exact?: boolean;
  /** Further paths that belong to this item (detail pages reached from it). */
  also?: string[];
  bases: readonly BaseRole[];
}

export const PROMPT_TEXT = 'prompts';

export const NAV_PAGES: readonly NavPage[] = [
  { key: 'dashboard', label: 'Dashboard', group: 'Main', href: '/', exact: true, bases: CORE },
  { key: 'alerts', label: 'Alerts', group: 'Main', href: '/alerts', bases: CORE },
  { key: 'library', label: 'S&C Board', group: 'Main', href: '/library', also: ['/pulse/skills'], bases: BASE_ROLES },
  { key: 'pulse.overview', label: 'Overview', group: 'Work Pulse', href: '/pulse/cio', bases: CORE },
  { key: 'pulse.me', label: 'My Pulse', group: 'Work Pulse', href: '/pulse/me', bases: WORK },
  // A viewer never opens another person's Pulse, so Users is not one of its own pages.
  { key: 'pulse.users', label: 'Users', group: 'Work Pulse', href: '/pulse/users', also: ['/pulse/user/'], bases: WORK.filter(r => r !== 'viewer') },
  { key: 'pulse.dept', label: 'Departments', group: 'Work Pulse', href: '/pulse/dept', bases: WORK },
  { key: 'pulse.sowhat', label: 'So What', group: 'Work Pulse', href: '/pulse/so-what', bases: ADMIN_MANAGER },
  { key: 'pulse.coaching', label: 'Team Coaching', group: 'Work Pulse', href: '/pulse/coaching', bases: ADMIN_MANAGER },
  { key: 'code.overview', label: 'Overview', group: 'Developer Pulse', href: '/pulse/code', exact: true, bases: CORE },
  { key: 'code.me', label: 'My Developer Pulse', group: 'Developer Pulse', href: '/pulse/code/me', bases: DEV },
  { key: 'code.users', label: 'Users', group: 'Developer Pulse', href: '/pulse/code/users', bases: DEV.filter(r => r !== 'viewer') },
  { key: 'code.dept', label: 'Departments', group: 'Developer Pulse', href: '/pulse/code/dept', bases: DEV },
  { key: 'code.sowhat', label: 'So What', group: 'Developer Pulse', href: '/pulse/code/so-what', bases: ADMIN_MANAGER },
  { key: 'code.coaching', label: 'Team Coaching', group: 'Developer Pulse', href: '/pulse/code/coaching', bases: ADMIN_MANAGER },
  { key: 'code.framework', label: 'Dev Framework Alignment', group: 'Developer Pulse', href: '/pulse/code/framework', bases: CORE },
  { key: 'code.value', label: 'Value', group: 'Developer Pulse', href: '/pulse/code/value', bases: CORE },
  { key: 'usecases.overview', label: 'Overview', group: 'Use Cases', href: '/use-cases', bases: ADMIN_MANAGER },
  { key: 'usecases.governance', label: 'Governance', group: 'Use Cases', href: '/pulse/use-cases', bases: CORE },
  { key: 'finops.overview', label: 'Overview', group: 'FinOps', href: '/finops', exact: true, bases: ADMIN_MANAGER },
  { key: 'finops.spendreview', label: 'Spend Review', group: 'FinOps', href: '/finops/spend-review', exact: true, bases: ADMIN_MANAGER },
  { key: 'audit', label: 'Audit Log', group: 'Governance', href: '/audit', bases: ADMIN_MANAGER },
  { key: PROMPT_TEXT, label: 'See prompt text', group: 'Governance', bases: ADMIN_MANAGER },
  { key: 'reports', label: 'Reports', group: 'Governance', href: '/reports', bases: CORE },
  { key: 'boardpack', label: 'Board pack', group: 'Governance', href: '/pulse/board-pack', bases: ADMIN_MANAGER },
  { key: 'admin.pulse', label: 'Admin → Work Pulse', group: 'Admin', href: '/admin/pulse', bases: ADMIN_MANAGER },
  { key: 'admin.code', label: 'Admin → Developer Pulse', group: 'Admin', href: '/admin/code-pulse', bases: ADMIN_MANAGER },
];

export type NavKey = string;

const BY_KEY = new Map(NAV_PAGES.map(p => [p.key, p]));

export function navPage(key: NavKey): NavPage | undefined {
  return BY_KEY.get(key);
}

/** The pages a starting role can be given (admin excluded: it has everything). */
export function pagesForBase(base: BaseRole): NavPage[] {
  return NAV_PAGES.filter(p => p.bases.includes(base));
}

/** Pages a Manager sees for their own department only; prompts follow the same rule. */
const OWN_DEPARTMENT_PAGES: readonly NavKey[] = ['pulse.sowhat', 'pulse.coaching', 'code.sowhat', 'code.coaching', 'audit', PROMPT_TEXT, 'boardpack'];

/**
 * What adding a page beyond the starting role's own opens, for the Roles page; null for a page
 * the role has anyway, and for a person's own pages, which only ever show their own work.
 */
export function addedPageNote(base: BaseRole, key: NavKey): string | null {
  if (baseReaches(base, key) || key === 'pulse.me' || key === 'code.me') return null;
  if (key === 'finops.overview') return "Shows everyone's spend, as a Manager sees it";
  if (key === 'finops.spendreview') return "Shows everyone's spend, person by person, as a Manager sees it";
  if (key === PROMPT_TEXT) return "Shows what people in the person's own department typed, as a Manager sees it";
  if (OWN_DEPARTMENT_PAGES.includes(key)) return "Shows the person's own department, as a Manager sees it";
  return 'Shows the whole organisation, as a Manager sees it';
}

/** Pages that show other people's prompt text to someone who has them as a Manager does (lib/auth/content-access.ts). */
const PROMPT_TEXT_PAGES: readonly NavKey[] = ['audit', 'alerts', 'finops.spendreview', 'pulse.overview', 'pulse.users', 'pulse.dept', 'code.users', 'admin.pulse'];

/** What decides which pages a role has. */
export interface RolePages { base: BaseRole; off: readonly NavKey[]; extra: readonly NavKey[] }

/** Whether a role has a page the way a Manager does: a Manager's own, or one added to another role. */
export function asManager(role: RolePages, key: NavKey): boolean {
  return rolePages(role.base, role.off, role.extra).includes(key) && (role.base === 'manager' || !baseReaches(role.base, key));
}

/** The pages on which a role with "See prompt text" reads its own department's prompts. */
export function promptTextPages(role: RolePages): string[] {
  return NAV_PAGES.filter(p => PROMPT_TEXT_PAGES.includes(p.key) && asManager(role, p.key))
    .map(p => (['Work Pulse', 'Developer Pulse'].includes(p.group) ? `${p.group} ${p.label}` : p.label));
}

/**
 * The note beside "See prompt text" on the Roles page once it is ticked. Prompts show only on a page
 * the role has as a Manager does, so the tick alone does nothing for a role that starts from any other.
 */
export function promptTextNote(base: BaseRole, on: readonly NavKey[]): string | null {
  const off = pagesForBase(base).map(p => p.key).filter(k => !on.includes(k));
  const pages = promptTextPages({ base, off, extra: on });
  if (pages.length > 0) {
    if (baseReaches(base, PROMPT_TEXT)) return null;
    return `Shows what people in the person's own department typed, on ${pages.length > 1 ? `${pages.slice(0, -1).join(', ')} and ${pages.at(-1)}` : pages[0]}.`;
  }
  return "Shows nobody else's prompts on its own. Tick Audit Log too, and make sure each person has a confirmed department.";
}

/** What a role is, as far as page access goes. */
export interface RoleAccess {
  key: string;
  name: string;
  base: BaseRole;
  /** Pages switched off, from those its starting role reaches. */
  off: string[];
  /** Pages added beyond those its starting role reaches. */
  extra?: string[];
  /** Every page the role can open: the starting role's, minus `off`, plus `extra`. */
  pages?: string[];
}

/** The pages a role can open. Admin: every page. */
export function rolePages(base: string, off: readonly string[] = [], extra: readonly string[] = []): string[] {
  if (base === 'admin') return NAV_PAGES.map(p => p.key);
  if (!isBaseRole(base)) return [];
  const out = new Set(pagesForBase(base).map(p => p.key).filter(k => !off.includes(k)));
  for (const k of extra) if (BY_KEY.has(k)) out.add(k);
  return [...out];
}

/** Whether a page belongs to the starting role itself (not added). */
export function baseReaches(base: string | undefined, key: NavKey): boolean {
  const page = BY_KEY.get(key);
  return !!page && isBaseRole(base) && page.bases.includes(base);
}

/**
 * Whether a caller may use a page. `base` is the caller's starting role
 * (session.role before any grantPage); `access` is its role. Without `access`
 * (a session built before roles were editable, a test session) the starting
 * role's pages apply.
 */
export function navAllowed(base: string | undefined, access: Pick<RoleAccess, 'off' | 'pages'> | undefined | null, key: NavKey): boolean {
  if (base === 'admin') return true;
  if (access?.pages) return access.pages.includes(key);
  if (!baseReaches(base, key)) return false;
  return !(access?.off ?? []).includes(key);
}

/** The item a path belongs to, if any. */
export function navKeyForPath(pathname: string): NavKey | null {
  let best: { key: string; len: number } | null = null;
  for (const p of NAV_PAGES) {
    if (!p.href) continue;
    const candidates = [p.href, ...(p.also ?? [])];
    for (const c of candidates) {
      const hit = p.exact && c === p.href
        ? pathname === c
        : pathname === c || pathname.startsWith(c.endsWith('/') ? c : `${c}/`);
      if (hit && (!best || c.length > best.len)) best = { key: p.key, len: c.length };
    }
  }
  return best?.key ?? null;
}

/**
 * The role a page should treat its visitor as, in the browser: the same rule
 * as grantPage on the server (lib/auth/nav-access.ts). An added page works as
 * it does for a Manager; every other page as for the starting role.
 */
export function pageRole(user: { role?: string; navPages?: string[] | null } | undefined, key: NavKey): string {
  const role = user?.role ?? '';
  if (role === 'admin' || !user?.navPages) return role;
  return user.navPages.includes(key) && !baseReaches(role, key) ? 'manager' : role;
}
