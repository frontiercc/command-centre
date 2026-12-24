// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Admin → Roles: list, create, edit and delete roles (lib/auth/roles.ts).
// Admin only: whoever can edit roles can give themselves any page.
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin-auth';
import { logAccess } from '@/lib/audit/log';
import { errorResponse } from '@/lib/api/errors';
import {
  RoleError, createRole, deleteRole, listDepartmentRoles, listDepartments, listRoles, updateRole,
} from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

type Admin = NonNullable<Awaited<ReturnType<typeof requireAdmin>>>;

function audit(request: NextRequest, admin: Admin, action: 'READ' | 'WRITE' | 'DELETE', outcome: 'success' | 'denied' | 'failure', detail?: string) {
  return logAccess({
    actorId: admin.userId!, actorEmail: admin.email!,
    actorIp: request.headers.get('x-forwarded-for') || undefined,
    resource: 'admin/roles', action, outcome, detail,
  });
}

function roleErrorResponse(e: unknown, context: string): NextResponse {
  if (e instanceof RoleError) return NextResponse.json(e.responseBody(), { status: e.status });
  return errorResponse(context, e, { message: 'Could not save the role.' });
}

async function body(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const b = await request.json();
    return b && typeof b === 'object' ? b as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  try {
    const [roles, departments, departmentRoles] = await Promise.all([listRoles(), listDepartments(), listDepartmentRoles()]);
    await audit(request, admin, 'READ', 'success');
    return NextResponse.json({ roles, departments, departmentRoles });
  } catch (e) {
    return errorResponse('api/admin/roles', e, { message: 'Could not load the roles.' });
  }
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const b = await body(request);
  try {
    const role = await createRole({ name: b.name, base: b.base, off: b.off, extra: b.extra });
    await audit(request, admin, 'WRITE', 'success', `create ${role.key} (${role.name}, from ${role.base})`);
    return NextResponse.json({ role }, { status: 201 });
  } catch (e) {
    await audit(request, admin, 'WRITE', e instanceof RoleError ? 'denied' : 'failure', 'create');
    return roleErrorResponse(e, 'api/admin/roles POST');
  }
}

export async function PATCH(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const b = await body(request);
  const key = typeof b.key === 'string' ? b.key : '';
  try {
    const role = await updateRole(key, { name: b.name, off: b.off, extra: b.extra });
    await audit(request, admin, 'WRITE', 'success', `update ${key}: off=${role.off.join(',') || 'none'} added=${role.extra.join(',') || 'none'}`);
    return NextResponse.json({ role });
  } catch (e) {
    await audit(request, admin, 'WRITE', e instanceof RoleError ? 'denied' : 'failure', `update ${key}`);
    return roleErrorResponse(e, 'api/admin/roles PATCH');
  }
}

export async function DELETE(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const key = request.nextUrl.searchParams.get('key') ?? '';
  try {
    await deleteRole(key);
    await audit(request, admin, 'DELETE', 'success', `delete ${key}`);
    return NextResponse.json({ ok: true });
  } catch (e) {
    await audit(request, admin, 'DELETE', e instanceof RoleError ? 'denied' : 'failure', `delete ${key}`);
    return roleErrorResponse(e, 'api/admin/roles DELETE');
  }
}
