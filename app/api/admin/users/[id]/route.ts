// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, hashPassword } from '@/lib/auth/admin-auth';
import type { UserRole } from '@/lib/auth/admin-auth';
import {
  listAdminUsers,
  findAdminById,
  updateAdminRole,
  updateAdminPasswordAndSso,
  updateAdminDepartment,
  updateAdminLinkedAgent,
  updateAdminSsoEnabled,
  deleteUserSessions,
  deleteAdminUser,
  AdminUserRow,
} from '@/lib/db/admin-queries';
import { logAuthEvent } from '@/lib/db/auth-events';
import { logAccess } from '@/lib/audit/log';
import { recordManualDepartment } from '@/lib/directory/department-sync';
import { tidyDepartment } from '@/lib/directory/department-rules';
import { departmentAsSpelled } from '@/lib/directory/department-spelling';
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '@/lib/auth/password-policy';
import { FOLLOW_DEPARTMENT, confirmDepartment, departmentUnconfirmed, RoleError, roleChoiceOf, resolveAccess, setAccountRole } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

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
    autoEnrolled: user.password_hash === '__otel_pending__',
    ssoEnabled: user.sso_enabled === 1,
  };
}

// ─── PATCH /api/admin/users/[id] ─────────────────────────────────────────────

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin(request);
  if (!session) {
    return NextResponse.json(
      { error: 'forbidden', message: 'Admin role required' },
      { status: 403 }
    );
  }

  const { id } = await params;

  let body: { role?: string; password?: string; department?: string | null; linkedCoworkUserId?: string | null; sso_enabled?: 0 | 1; confirmDepartment?: true };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'invalid_body', message: 'Request body must be valid JSON' },
      { status: 400 }
    );
  }

  const { role, password, linkedCoworkUserId, sso_enabled: ssoEnabledInput } = body;
  let department = body.department;

  const confirming = body.confirmDepartment === true;

  if (!role && !password && department === undefined && linkedCoworkUserId === undefined && ssoEnabledInput === undefined && !confirming) {
    return NextResponse.json(
      { error: 'missing_fields', message: 'At least one of role, password, department, linkedCoworkUserId, sso_enabled, or confirmDepartment is required' },
      { status: 400 }
    );
  }

  if (ssoEnabledInput !== undefined && ssoEnabledInput !== 0 && ssoEnabledInput !== 1) {
    return NextResponse.json(
      { error: 'invalid_sso_enabled', message: 'sso_enabled must be 0 or 1' },
      { status: 400 }
    );
  }

  const target = await findAdminById(id);
  if (!target) {
    return NextResponse.json(
      { error: 'not_found', message: 'User not found' },
      { status: 404 }
    );
  }

  if (role !== undefined) {
    const VALID_ROLES: UserRole[] = ['admin', 'viewer', 'manager', 'cowork', 'code', 'pulse'];
    // A built-in role, a custom role's key (lib/auth/roles.ts), or following the department.
    const builtIn = VALID_ROLES.includes(role as UserRole);
    if (!builtIn && (typeof role !== 'string' || !role)) {
      return NextResponse.json({ error: 'invalid_role', message: 'Pick a role.' }, { status: 400 });
    }
    // Protect last admin from being demoted to any non-admin role
    if (role !== 'admin' && target.role === 'admin') {
      const adminCount = (await listAdminUsers()).filter(u => u.role === 'admin').length;
      if (adminCount <= 1) {
        return NextResponse.json(
          { error: 'last_admin', message: 'Cannot change the role of the last admin user' },
          { status: 409 }
        );
      }
    }
    if (builtIn) {
      await updateAdminRole(id, role as UserRole);
    } else {
      try {
        await setAccountRole(id, role === FOLLOW_DEPARTMENT ? FOLLOW_DEPARTMENT : role);
      } catch (e) {
        if (e instanceof RoleError) return NextResponse.json(e.responseBody(), { status: e.status });
        throw e;
      }
    }
    await logAuthEvent({
      eventType: 'admin_role_updated',
      details: JSON.stringify({ targetUserId: id, targetEmail: target.email, newRole: role, updatedBy: session.email }),
    });
  }

  const logDepartment = (detail: string) => logAccess({
    actorId: session.userId ?? '', actorEmail: session.email ?? '', actorIp: request.headers.get('x-forwarded-for') || undefined,
    resource: 'admin/users', action: 'WRITE', outcome: 'success', detail,
  });

  if (department !== undefined) {
    // One already theirs keeps its spelling; anything else takes the spelling in use.
    const typed = tidyDepartment(department);
    department = typed === tidyDepartment(target.department) ? typed || null
      : await departmentAsSpelled(typed, { userId: target.linked_cowork_user_id, accountIds: [id] });
    await updateAdminDepartment(id, department ?? null);
    // Set by hand: department sync leaves it alone until an admin returns it
    // to the directory. Only a real change counts, so saving the same value
    // never locks a department the directory manages.
    if (tidyDepartment(target.department) !== tidyDepartment(department ?? null)) {
      await recordManualDepartment({
        adminUserId: id,
        userIds: target.linked_cowork_user_id ? [target.linked_cowork_user_id] : [],
        from: target.department,
        to: department ?? null,
      });
      await logDepartment(`department set: ${target.email} (${tidyDepartment(department ?? null) || 'none'})`);
    }
  }

  if (confirming) {
    await confirmDepartment(id);
    await logAuthEvent({
      eventType: 'admin_department_confirmed',
      details: JSON.stringify({ targetUserId: id, targetEmail: target.email, department: target.department, updatedBy: session.email }),
    });
    await logDepartment(`department confirmed: ${target.email} (${target.department ?? 'none'})`);
  }

  if (linkedCoworkUserId !== undefined) {
    await updateAdminLinkedAgent(id, linkedCoworkUserId ?? null);
  }

  if (ssoEnabledInput !== undefined) {
    await updateAdminSsoEnabled(id, ssoEnabledInput === 1);
    await logAuthEvent({
      eventType: 'admin_sso_enabled_updated',
      details: JSON.stringify({ targetUserId: id, targetEmail: target.email, ssoEnabled: ssoEnabledInput === 1, updatedBy: session.email }),
    });
  }

  if (password !== undefined) {
    if (password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: 'invalid_password', message: PASSWORD_TOO_SHORT },
        { status: 400 }
      );
    }

    await updateAdminPasswordAndSso(id, hashPassword(password));
    await deleteUserSessions(id);
    await logAuthEvent({
      eventType: 'admin_password_updated',
      details: JSON.stringify({ targetUserId: id, targetEmail: target.email, updatedBy: session.email }),
    });
  }

  const updated = (await findAdminById(id)) as AdminUserRow;
  return NextResponse.json({ user: await toSafeUser(updated) });
}

// ─── DELETE /api/admin/users/[id] ────────────────────────────────────────────

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin(request);
  if (!session) {
    return NextResponse.json(
      { error: 'forbidden', message: 'Admin role required' },
      { status: 403 }
    );
  }

  const { id } = await params;

  // Cannot delete yourself
  if (session.userId === id) {
    return NextResponse.json(
      { error: 'cannot_delete_self', message: 'You cannot delete your own account' },
      { status: 409 }
    );
  }

  const target = await findAdminById(id);
  if (!target) {
    return NextResponse.json(
      { error: 'not_found', message: 'User not found' },
      { status: 404 }
    );
  }

  // Cannot delete the last admin
  if (target.role === 'admin') {
    const adminCount = (await listAdminUsers()).filter(u => u.role === 'admin').length;
    if (adminCount <= 1) {
      return NextResponse.json(
        { error: 'last_admin', message: 'Cannot delete the last admin user' },
        { status: 409 }
      );
    }
  }

  await deleteUserSessions(id);
  await deleteAdminUser(id);

  await logAuthEvent({
    eventType: 'admin_user_deleted',
    details: JSON.stringify({ targetUserId: id, targetEmail: target.email, deletedBy: session.email }),
  });

  return NextResponse.json({ success: true });
}
