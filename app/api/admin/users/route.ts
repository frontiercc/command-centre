// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { asc, sql } from 'drizzle-orm';
import { getAdminSession, requireAdmin, hashPassword } from '@/lib/auth/admin-auth';
import type { UserRole } from '@/lib/auth/admin-auth';
import {
  listAdminUsers,
  createAdminUser,
  findAdminByEmail,
  AdminUserRow,
} from '@/lib/db/admin-queries';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { logAuthEvent } from '@/lib/db/auth-events';
import { logAccess } from '@/lib/audit/log';
import { linkLoginQuietly, ownRecordId, recordsToJoin } from '@/lib/db/link-login';
import { recordManualDepartment } from '@/lib/directory/department-sync';
import { departmentAsSpelled } from '@/lib/directory/department-spelling';
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '@/lib/auth/password-policy';
import { FOLLOW_DEPARTMENT, departmentUnconfirmed, getRole, resolveAccess, roleChoiceOf } from '@/lib/auth/roles';

// ─── Safe user shape (no password_hash) ──────────────────────────────────────

async function toSafeUser(user: AdminUserRow) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
    /** What the account's role picker shows: a role key, or 'department'. */
    roleChoice: roleChoiceOf(user),
    /** The role the account has right now, its department's included. */
    roleName: (await resolveAccess(user)).name,
    department: user.department ?? null,
    departmentUnconfirmed: departmentUnconfirmed(user),
    linkedCoworkUserId: user.linked_cowork_user_id ?? null,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
    lastLoginAt: user.last_login_at,
    totpEnabled: user.totp_enabled === 1,
    otelPending: user.password_hash === '__otel_pending__',
    // SSO admin card / accounts table: server-computed provenance + eligibility.
    // NEVER derive these on the client — password_hash itself never leaves this function.
    autoEnrolled: user.password_hash === '__otel_pending__',
    ssoEnabled: user.sso_enabled === 1,
  };
}

// ─── GET /api/admin/users ─────────────────────────────────────────────────────

// Disable Next.js route caching — all API routes read live data from the database
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json(
      { error: 'unauthenticated', message: 'Authentication required' },
      { status: 401 }
    );
  }
  if (session.role !== 'admin') {
    await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'admin/users', action: 'READ', outcome: 'denied' });
    return NextResponse.json({ error: 'forbidden', message: 'Admin access required' }, { status: 403 });
  }
  await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'admin/users', action: 'READ', outcome: 'success' });

  const users = await listAdminUsers();
  // Also return the people in telemetry, for the Access & Keys page's "Linked person" dropdown.
  // NULLS FIRST spelled out explicitly — Postgres's ASC default sorts NULLs
  // LAST, and the dropdown lists unnamed people first.
  const client = await getTypedClient();
  const agents = await client
    .select({ id: schema.users.id, display_name: schema.users.display_name })
    .from(schema.users)
    .orderBy(sql`${schema.users.display_name} ASC NULLS FIRST`, asc(schema.users.id));
  const joins = await recordsToJoin(client);
  return NextResponse.json({ users: await Promise.all(users.map(async u => ({ ...await toSafeUser(u), joinsUserId: joins.get(u.id) ?? null }))), agents });
}

// ─── POST /api/admin/users ────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  const session = await requireAdmin(request);
  if (!session) {
    return NextResponse.json(
      { error: 'forbidden', message: 'Admin role required' },
      { status: 403 }
    );
  }

  let body: { email?: string; password?: string; displayName?: string; role?: string; department?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_body', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  const { email, password, displayName, role, department } = body;

  if (!email) {
    return NextResponse.json(
      { error: 'missing_fields', message: 'Email is required' },
      { status: 400 }
    );
  }

  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    return NextResponse.json(
      { error: 'invalid_password', message: PASSWORD_TOO_SHORT },
      { status: 400 }
    );
  }

  // A built-in role, a custom role's key (lib/auth/roles.ts), or following the department.
  const VALID_ROLES: UserRole[] = ['admin', 'viewer', 'manager', 'cowork', 'code', 'pulse'];
  let baseRole: UserRole;
  let customRole: string | null = null;
  let followDepartment = false;
  if (role && VALID_ROLES.includes(role as UserRole)) {
    baseRole = role as UserRole;
  } else if (role === FOLLOW_DEPARTMENT) {
    baseRole = 'pulse';
    followDepartment = true;
  } else {
    const custom = typeof role === 'string' && role ? await getRole(role) : null;
    if (!custom || custom.builtIn) {
      return NextResponse.json({ error: 'invalid_role', message: 'Pick a role.' }, { status: 400 });
    }
    baseRole = custom.base as UserRole;
    customRole = custom.key;
  }

  const existing = await findAdminByEmail(email);
  if (existing) {
    return NextResponse.json(
      { error: 'email_exists', message: 'An account with this email already exists.' },
      { status: 409 }
    );
  }

  const passwordHash = hashPassword(password);
  const chosen = baseRole !== 'admin' ? await departmentAsSpelled(department) : null;
  const created = await createAdminUser({
    email,
    passwordHash,
    displayName: displayName ?? null,
    role: baseRole,
    department: chosen,
    customRole,
    followDepartment,
  });
  // Set by hand, as with Set dept: department sync keeps it until it is returned to the directory.
  if (chosen) await recordManualDepartment({ adminUserId: created.id, from: null, to: chosen });
  // Somebody already sending activity is joined to it at once.
  const client = await getTypedClient();
  const own = await ownRecordId(client, created.email);
  if (own) await linkLoginQuietly(client, created.email, own);

  await logAuthEvent({
    eventType: 'admin_user_created',
    details: JSON.stringify({ email, role, createdBy: session.email }),
  });

  return NextResponse.json({ user: await toSafeUser((await findAdminByEmail(created.email)) ?? created) }, { status: 201 });
}
