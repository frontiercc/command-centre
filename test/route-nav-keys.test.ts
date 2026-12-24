// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Page access on API routes (lib/auth/nav-access.ts, lib/auth/nav-catalogue.ts).
//
// 1. Every page key a route names exists, and reaches every built-in role the
//    route admits today (test/helpers/route-role-matrix.ts). Roles start with
//    nothing switched off, so this is what keeps the built-in roles' access
//    exactly as it was.
// 2. Every route open to a non-admin role makes a page decision, unless it is
//    listed below with a reason. A new route behind a sidebar item therefore
//    fails here until someone says which page it belongs to.
// 3. The catalogue's own rules.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { ROUTE_ROLE_MATRIX, type MatrixEntry, type Role } from './helpers/route-role-matrix';
import { NAV_PAGES, navAllowed, navKeyForPath, navPage, pagesForBase } from '@/lib/auth/nav-catalogue';

const API_ROOT = path.join(__dirname, '..', 'app', 'api');

// Routes open to non-admin roles that belong to no single page.
const NO_PAGE: Record<string, string> = {
  'config GET': 'settings every page reads; non-admins get a narrowed set',
  'users GET': 'the people pickers on many pages; payload narrows by role',
  'ask GET': 'whether Ask the data is available; only an admin ever gets a yes',
  'admin/mfa/setup GET': "the caller's own MFA",
  'admin/mfa/setup POST': "the caller's own MFA",
  'admin/mfa/disable POST': "the caller's own MFA",
  'finance/spend-review/[userId] GET': "anyone's review needs Spend Review on (lib/finance/spend-review-access.ts); one's own is always open",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === 'route.ts') out.push(p);
  }
  return out;
}

/** The page keys each handler's gate names: grantPage/navForbidden, gateContentRead's nav, or the skill-draft gate's. */
function handlerKeys(): Map<string, string[] | null> {
  const out = new Map<string, string[] | null>();
  for (const f of walk(API_ROOT)) {
    const rel = path.relative(API_ROOT, path.dirname(f)).split(path.sep).join('/');
    const parts = fs.readFileSync(f, 'utf8').split(/export async function (GET|POST|PUT|PATCH|DELETE)\b/);
    for (let i = 1; i < parts.length; i += 2) {
      const body = parts[i + 1];
      const keys = new Set<string>();
      let decided = false;
      for (const m of body.matchAll(/(?:navForbidden|grantPage)\(session, \[([^\]]*)\]/g)) {
        decided = true;
        for (const k of m[1].matchAll(/'([^']+)'/g)) keys.add(k[1]);
      }
      // One person's figures: their own page, or Users (personPage).
      for (const m of body.matchAll(/personPage\(session, .*?, '([^']+)', '([^']+)'\)/g)) {
        decided = true;
        keys.add(m[1]).add(m[2]);
      }
      // A page that opens the route without a Manager's rights.
      for (const m of body.matchAll(/!sessionCanAny\(session, \[([^\]]*)\]\)/g)) {
        decided = true;
        for (const k of m[1].matchAll(/'([^']+)'/g)) keys.add(k[1]);
      }
      for (const m of body.matchAll(/resolveUserId\(request, session\)/g)) {
        void m;
        decided = true;
        for (const k of ['pulse.me', 'pulse.users', 'admin.pulse']) keys.add(k);
      }
      const content = body.match(/gateContentRead\([^)]*\)/);
      if (content && !/adminOnly: true/.test(content[0])) {
        decided = true;
        const nav = content[0].match(/nav: \[([^\]]*)\]/);
        if (nav) for (const k of nav[1].matchAll(/'([^']+)'/g)) keys.add(k[1]);
        else keys.add('audit');
      }
      const skillGate = body.match(/await gate\(request, params(?:, \[([^\]]*)\])?\)/);
      if (skillGate) {
        decided = true;
        if (skillGate[1]) for (const k of skillGate[1].matchAll(/'([^']+)'/g)) keys.add(k[1]);
        else keys.add('usecases.overview');
      }
      out.set(`${rel} ${parts[i]}`, decided ? [...keys] : null);
    }
  }
  return out;
}

function admitted(entry: MatrixEntry): readonly Role[] | 'self' | null {
  if (entry === 'NON_SESSION') return null;
  if (entry === 'SELF_OR_DATA') return 'self';
  return Array.isArray(entry) ? entry : (entry as { roles: readonly Role[] }).roles;
}

describe('page access on API routes', () => {
  const keys = handlerKeys();

  it('names only pages that exist', () => {
    const unknown: string[] = [];
    for (const [handler, ks] of keys) for (const k of ks ?? []) if (!navPage(k)) unknown.push(`${handler}: ${k}`);
    expect(unknown).toEqual([]);
  });

  it('keeps every built-in role the route admits today', () => {
    const lost: string[] = [];
    for (const [handler, ks] of keys) {
      if (!ks || ks.length === 0) continue;
      const roles = admitted(ROUTE_ROLE_MATRIX[handler]);
      if (!Array.isArray(roles)) continue;
      for (const role of roles) {
        if (!ks.some(k => navAllowed(role, { off: [] }, k))) lost.push(`${handler}: ${role}`);
      }
    }
    expect(lost, 'These roles would lose a route they have today').toEqual([]);
  });

  it('makes a page decision on every route a non-admin can call', () => {
    const undecided: string[] = [];
    for (const [handler, entry] of Object.entries(ROUTE_ROLE_MATRIX)) {
      const roles = admitted(entry);
      if (roles === null) continue;
      if (Array.isArray(roles) && roles.every(r => r === 'admin')) continue;
      if (handler in NO_PAGE) continue;
      if (!keys.get(handler)) undecided.push(handler);
    }
    expect(undecided, 'Say which page each belongs to (navForbidden), or list it in NO_PAGE with a reason').toEqual([]);
  });
});

describe('page catalogue', () => {
  it('admin reaches every page; a switched-off page is refused; a page outside the starting role never opens', () => {
    for (const p of NAV_PAGES) expect(navAllowed('admin', { off: [p.key] }, p.key)).toBe(true);
    expect(navAllowed('manager', { off: [] }, 'audit')).toBe(true);
    expect(navAllowed('manager', { off: ['audit'] }, 'audit')).toBe(false);
    // With the role's page list, an added page opens and a removed one does not.
    expect(navAllowed('viewer', { off: [], pages: ['audit'] }, 'audit')).toBe(true);
    expect(navAllowed('viewer', { off: [], pages: ['audit'] }, 'dashboard')).toBe(false);
    expect(navAllowed('viewer', { off: [] }, 'audit')).toBe(false);
    expect(navAllowed('pulse', { off: [] }, 'dashboard')).toBe(false);
    expect(navAllowed('pulse', undefined, 'pulse.me')).toBe(true);
    expect(navAllowed(undefined, undefined, 'library')).toBe(false);
    expect(navAllowed('manager', { off: [] }, 'no.such.page')).toBe(false);
  });

  it('maps paths to their sidebar item', () => {
    expect(navKeyForPath('/')).toBe('dashboard');
    expect(navKeyForPath('/audit')).toBe('audit');
    expect(navKeyForPath('/pulse/code')).toBe('code.overview');
    expect(navKeyForPath('/pulse/code/me')).toBe('code.me');
    expect(navKeyForPath('/pulse/user/abc')).toBe('pulse.users');
    expect(navKeyForPath('/pulse/users')).toBe('pulse.users');
    expect(navKeyForPath('/pulse/use-cases')).toBe('usecases.governance');
    expect(navKeyForPath('/use-cases/xyz')).toBe('usecases.overview');
    expect(navKeyForPath('/finops/spend-review')).toBe('finops.spendreview');
    // A person's own review is reached from My Pulse; its route decides.
    expect(navKeyForPath('/finops/spend-review/u1')).toBeNull();
    expect(navKeyForPath('/admin/security')).toBeNull();
    expect(navKeyForPath('/pulse/so-what')).toBe('pulse.sowhat');
    expect(navKeyForPath('/pulse/code/coaching')).toBe('code.coaching');
    expect(navKeyForPath('/pulse/board-pack')).toBe('boardpack');
    // Reached from several pages, so it belongs to none.
    expect(navKeyForPath('/pulse/person/u1')).toBeNull();
    expect(navKeyForPath('/pulse/people')).toBeNull();
  });

  it('offers a starting role only the pages it reaches', () => {
    expect(pagesForBase('viewer').map(p => p.key)).not.toContain('audit');
    expect(pagesForBase('viewer').map(p => p.key)).not.toContain('prompts');
    expect(pagesForBase('manager').map(p => p.key)).toContain('prompts');
    expect(pagesForBase('code').map(p => p.key)).not.toContain('pulse.me');
  });
});
