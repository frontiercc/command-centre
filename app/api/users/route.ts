// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. The PUT handler runs its own inline UPDATE;
// every function imported from lib/db/queries.ts is async.
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import {
  getUsers,
  getUsersPage,
  getUserById,
  getUserAdoptionHealth,
  getUserPrimarySurface,
  getUserMessageCount7d,
  getUserAlerts,
  getSnapshotsForUser,
  getUserProductDays,
  deleteUserData,
  getAllUserAdoptionHealth,
  getAllUserPrimarySurfaces,
  getAllUserMessageCounts7d,
  getAllUserOpenAlertCounts,
  getCoworkUserProjects,
  getCoworkUserSessions,
  deactivateUser,
  reactivateUser,
} from '@/lib/db/queries';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { requireAdmin, getAdminSession, canAccessCorePlatform } from '@/lib/auth/admin-auth';
import { sessionCanAny } from '@/lib/auth/nav-access';
import { logAccess } from '@/lib/audit/log';
import { updateAdminDepartment } from '@/lib/db/admin-queries';
import { readPersonDepartments } from '@/lib/pulse/department-members';
import { recordManualDepartment } from '@/lib/directory/department-sync';
import { tidyDepartment } from '@/lib/directory/department-rules';
import { accountsOutOfLine, accountsToChange } from '@/lib/directory/department-accounts';
import { departmentAsSpelled } from '@/lib/directory/department-spelling';
import { dropKept } from '@/lib/kept-figures';

// Disable Next.js route caching — all API routes read live data from the database
export const dynamic = 'force-dynamic';

/** Each person with the department that counts for them, their sign-in account's first, as every list and filter reads it. */
async function inTheirDepartment<T extends { id: string }>(people: T[]): Promise<Array<T & { department: string | null }>> {
  const departments = await readPersonDepartments(await getTypedClient());
  return people.map(p => ({ ...p, department: departments.get(p.id) ?? null }));
}

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const params = request.nextUrl.searchParams;

  // Non-admins never get per-user detail, the deactivated list, or the
  // activity/alert columns. Managers and viewers get a slim directory
  // (id, name, email, department) for the owner picker and the Audit Log /
  // Reports filters; every other role gets department names only, which is
  // all the S&C Board detail page reads.
  if (session.role !== 'admin') {
    if (params.get('deactivated') === 'true' || params.get('id')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    const includeAll = params.get('all') === 'true';
    const rows = await inTheirDepartment(await getUsers(includeAll));
    // Pages that filter by person or name an owner, for a role given one of them.
    if (canAccessCorePlatform(session.role) || sessionCanAny(session, ['audit', 'usecases.overview', 'reports'])) {
      return NextResponse.json(rows.map(u => ({
        id: u.id, display_name: u.display_name, email: u.email, department: u.department ?? null,
      })));
    }
    const departments = [...new Set(rows.map(u => u.department).filter((d): d is string => Boolean(d)))].sort();
    return NextResponse.json(departments.map(department => ({ department })));
  }

  // Admin → Users, Deactivated tab: one page of them.
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const search = (params.get('q') ?? '').slice(0, 200);
  if (params.get('deactivated') === 'true') {
    return NextResponse.json(await getUsersPage({ deactivated: true, search, page }));
  }

  const id = params.get('id');
  if (id) {
    const user = await getUserById(id);
    if (!user) return NextResponse.json({ error: 'Not found' }, { status: 404 });

    const thirtyDaysAgo = Math.floor(Date.now() / 1000) - 30 * 86400;

    const [
      coworkProjects, coworkRecentSessions, userAlerts,
      adoptionHealth, primarySurface, messages7d, snapshots30d, productDays,
    ] = await Promise.all([
      getCoworkUserProjects(id, thirtyDaysAgo),
      getCoworkUserSessions(id, thirtyDaysAgo),
      getUserAlerts(id),
      getUserAdoptionHealth(id),
      getUserPrimarySurface(id),
      getUserMessageCount7d(id),
      getSnapshotsForUser(id, 30),
      getUserProductDays(id, 30),
    ]);

    const detail = {
      ...user,
      adoption_health: adoptionHealth,
      primary_surface: primarySurface,
      messages_7d: messages7d,
      alerts: userAlerts,
      snapshots_30d: snapshots30d,
      product_days: productDays,
      coworkActivity: {
        projects: coworkProjects,
        recentSessions: coworkRecentSessions,
      },
    };

    return NextResponse.json(detail);
  }

  // `page=N` (and `q=`): one page of active people, for Admin → Users. Without
  // it, everyone active; `all=true` adds deactivated people, for filters such
  // as the Audit Log's that must offer them too.
  const includeAll = params.get('all') === 'true';

  const paged = params.has('page') ? await getUsersPage({ search, page }) : null;

  const [users0, alertMap, adoptionMap, surfaceMap, messageMap] = await Promise.all([
    paged ? paged.users : getUsers(includeAll),
    getAllUserOpenAlertCounts(),
    getAllUserAdoptionHealth(),
    getAllUserPrimarySurfaces(),
    getAllUserMessageCounts7d(),
  ]);

  const users = (await inTheirDepartment(users0)).map(user => ({
    ...user,
    adoption_health: adoptionMap.get(user.id) ?? 'inactive',
    primary_surface: surfaceMap.get(user.id) ?? 'None',
    messages_7d: messageMap.get(user.id) ?? 0,
    open_alerts: alertMap.get(user.id) ?? 0,
  }));

  return NextResponse.json(paged ? { ...paged, users } : users);
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ error: 'Forbidden: admin role required' }, { status: 403 });
  }
  const body = await request.json();
  const { id, display_name } = body;

  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  const user = await getUserById(id);
  if (!user) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const client = await getTypedClient();
  const a = schema.adminUsers;
  const accounts = await client.select({ id: a.id, department: a.department, createdAt: a.created_at }).from(a).where(eq(a.linked_cowork_user_id, id));
  // No department sent leaves it as it is, on both records. One already theirs keeps its spelling;
  // anything else takes the spelling in use.
  const sent = body.department !== undefined;
  const typed = tidyDepartment(body.department);
  const department = !sent ? user.department ?? null
    : typed === tidyDepartment(user.department) ? typed || null
    : await departmentAsSpelled(typed, { userId: id, accountIds: accounts.map(x => x.id) });
  await client
    .update(schema.users)
    .set({ ...(display_name !== undefined ? { display_name: display_name || null } : {}), department })
    .where(eq(schema.users.id, id));

  // A department changed by hand is kept by department sync until an admin
  // returns it to the directory. This form saves the name and department
  // together, so only a real change counts, on this record or the sign-in account: an account that
  // differs is brought into line even when this record already has the department saved.
  const outOfLine = sent ? accountsOutOfLine(department, accounts) : [];
  if (tidyDepartment(user.department) !== tidyDepartment(department) || outOfLine.length > 0) {
    // The sign-in account's too, whoever set it before, as "Set dept" on Access & Keys does: access and
    // every department figure read the account's first (accountsToChange says which account).
    const targets = accountsToChange(accounts);
    for (const t of targets) await updateAdminDepartment(t.id, department);
    const from = outOfLine[0] ? outOfLine[0].department ?? user.department : user.department;
    await recordManualDepartment({ adminUserId: (outOfLine[0] ?? targets[0])?.id ?? null, userIds: [id], from: tidyDepartment(from) === tidyDepartment(department) ? null : from ?? null, to: department });
    for (const t of targets) await client.update(a).set({ department_source: 'manual' }).where(eq(a.id, t.id));
    await logAccess({
      actorId: admin.userId ?? '', actorEmail: admin.email ?? '', actorIp: request.headers.get('x-forwarded-for') || undefined,
      resource: 'users', action: 'WRITE', outcome: 'success', detail: `department set: ${user.email ?? id} (${department ?? 'none'})`,
    });
  } else if (sent) {
    // The same department, stored with a stray space on the account: tidied, which is not a change.
    for (const t of accountsToChange(accounts)) if ((t.department ?? null) !== department) await updateAdminDepartment(t.id, department);
  }

  return NextResponse.json({ ok: true, department });
}

export async function PATCH(request: NextRequest) {
  if (!(await requireAdmin(request))) {
    return NextResponse.json({ error: 'Forbidden: admin role required' }, { status: 403 });
  }
  const body = await request.json();
  const { id, action } = body;

  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

  const user = await getUserById(id);
  if (!user) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  if (action === 'deactivate') {
    await deactivateUser(id, 'manual_admin');
    return NextResponse.json({ ok: true });
  }
  if (action === 'reactivate') {
    await reactivateUser(id);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: 'action must be deactivate or reactivate' }, { status: 400 });
}

export async function DELETE(request: NextRequest) {
  const session = await getAdminSession(request);
  const actor = { actorId: session.userId ?? 'unknown', actorEmail: session.email ?? 'unknown', actorIp: request.headers.get('x-forwarded-for') || undefined };
  if (!session.authenticated || session.role !== 'admin') {
    await logAccess({ ...actor, resource: 'users', action: 'DELETE', outcome: 'denied', detail: 'erasure attempt without admin role' });
    return NextResponse.json({ error: 'Forbidden: admin role required' }, { status: 403 });
  }
  const userId = request.nextUrl.searchParams.get('userId') || request.nextUrl.searchParams.get('id');
  if (!userId) {
    return NextResponse.json({ error: 'Missing id parameter' }, { status: 400 });
  }

  // Capture the target's identity BEFORE erasure — afterwards it's gone.
  const client = await getTypedClient();
  const targetRows = await client.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, userId)).limit(1);
  const targetEmail = targetRows[0]?.email ?? null;

  let result;
  try {
    result = await deleteUserData(userId);
  } catch (err) {
    await logAccess({
      ...actor,
      resource: 'users',
      action: 'DELETE',
      outcome: 'failure',
      detail: `erasure of user ${userId} FAILED: ${err instanceof Error ? err.message : 'unknown'}`,
    });
    throw err;
  }
  if (!result) {
    await logAccess({ ...actor, resource: 'users', action: 'DELETE', outcome: 'error', detail: `erasure requested for unknown user ${userId}` });
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  // The erasure cleared the kept figures, which name people, on every copy of the Hub; this one drops them now.
  dropKept('');

  await logAccess({ ...actor, resource: 'users', action: 'DELETE', outcome: 'success', detail: `GDPR/LGPD erasure of user ${userId} (${targetEmail ?? 'no email'})` });
  return NextResponse.json({ ok: true, deleted: result });
}
