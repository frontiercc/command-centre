// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Page access for API routes (lib/auth/nav-catalogue.ts, lib/auth/roles.ts).
 *
 * A route behind a sidebar item calls grantPage (or navForbidden) with its
 * page keys BEFORE its role check:
 *  - a page that belongs to the caller's starting role leaves the session as
 *    it is, so the route behaves exactly as before;
 *  - a page the role has added beyond its starting role makes the caller a
 *    Manager for this request, so the page works as it does for a Manager:
 *    whole-organisation figures and a Manager's actions (prompt text still
 *    follows its own tick, and prompts the department rule);
 *  - a page the role does not have leaves the role check to refuse the caller.
 *
 * Keys are any-of: a route that serves several pages (My Pulse and Users both
 * read /api/pulse/me) stays open while any of them is on.
 * test/route-nav-keys.test.ts checks every key a route names reaches every
 * role the route admits today, so the built-in roles keep exactly their access.
 */
import { NextResponse } from 'next/server';
import type { AdminSessionResult } from '@/lib/auth/admin-auth';
import { baseReaches, navAllowed, type NavKey } from '@/lib/auth/nav-catalogue';

export function sessionCan(session: AdminSessionResult, key: NavKey): boolean {
  return session.authenticated && navAllowed(session.access?.base ?? session.role, session.access, key);
}

export function sessionCanAny(session: AdminSessionResult, keys: readonly NavKey[]): boolean {
  return keys.some(k => sessionCan(session, k));
}

/**
 * Whether the caller has any of these pages. When one of them is an added page,
 * the session becomes a Manager's for the rest of this request, so name only
 * pages that show what the route returns. A route that can return one person's
 * figures uses personPage instead.
 */
export function grantPage(session: AdminSessionResult, keys: readonly NavKey[]): boolean {
  if (!sessionCanAny(session, keys)) return false;
  if (session.role === 'admin' || session.role === 'manager' || !session.access) return true;
  const base = session.access.base;
  if (keys.some(k => !baseReaches(base, k) && sessionCan(session, k))) session.role = 'manager';
  return true;
}

/**
 * Whether the caller may read one person's figures. Their own need their own
 * page or Users, and never make them a Manager; anyone else's need Users, so
 * neither being given My Pulse nor having Users switched off opens a colleague.
 * The route still applies the department rule to whoever is asked for.
 */
export function personPage(session: AdminSessionResult, own: boolean, mePage: NavKey, usersPage: NavKey): boolean {
  return own ? sessionCanAny(session, [mePage, usersPage]) : grantPage(session, [usersPage]);
}

/** A 403 when none of the pages is on for this caller, otherwise null (after grantPage). */
export function navForbidden(session: AdminSessionResult, keys: readonly NavKey[]): NextResponse | null {
  return grantPage(session, keys) ? null : NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

/** Whether this caller's role shows prompt text (Audit Log, prompt quotes, alert evidence). */
export function canSeePromptText(session: AdminSessionResult): boolean {
  return sessionCan(session, 'prompts');
}

/**
 * What a kept page built for one viewer must be keyed by (lib/kept-figures.ts): the role it was
 * built as and every page and tick behind it, so changing a role never serves figures kept for
 * the old one.
 */
export function roleCacheKey(session: AdminSessionResult): string {
  return `${session.role ?? ''}|${(session.access?.pages ?? []).join(',')}`;
}
