// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Admin → Roles → Department roles: give a department a role, or take it away.
// Everyone in the department who follows their department gets it. Admin only.
import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/admin-auth';
import { logAccess } from '@/lib/audit/log';
import { errorResponse } from '@/lib/api/errors';
import { RoleError, setDepartmentRole } from '@/lib/auth/roles';

export const dynamic = 'force-dynamic';

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  let b: Record<string, unknown> = {};
  try { b = await request.json(); } catch { /* empty body: refused below */ }
  const actorIp = request.headers.get('x-forwarded-for') || undefined;
  const detail = `${String(b.department ?? '')} -> ${b.roleKey ? String(b.roleKey) : 'none'}`;
  try {
    await setDepartmentRole(b.department, b.roleKey ?? null);
    await logAccess({ actorId: admin.userId!, actorEmail: admin.email!, actorIp, resource: 'admin/roles', action: 'WRITE', outcome: 'success', detail: `department ${detail}` });
    return NextResponse.json({ ok: true });
  } catch (e) {
    await logAccess({ actorId: admin.userId!, actorEmail: admin.email!, actorIp, resource: 'admin/roles', action: 'WRITE', outcome: e instanceof RoleError ? 'denied' : 'failure', detail: `department ${detail}` });
    if (e instanceof RoleError) return NextResponse.json(e.responseBody(), { status: e.status });
    return errorResponse('api/admin/roles/departments', e, { message: 'Could not save the department role.' });
  }
}
