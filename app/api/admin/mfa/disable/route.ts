// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { getAdminSession } from '@/lib/auth/admin-auth';
import { verifyPassword } from '@/lib/auth/admin-auth';
import { disableTotp, findAdminById } from '@/lib/db/admin-queries';
import { logAuthEvent } from '@/lib/db/auth-events';
import { clearFailedLogins, isAccountLocked, recordFailedLogin } from '@/lib/auth/lockout';
import { isRateLimited } from '@/lib/auth/rate-limit';

export const dynamic = 'force-dynamic';

const tooMany = () => NextResponse.json(
  { error: 'rate_limited', message: 'Too many wrong passwords. Wait 15 minutes, then try again.' },
  { status: 429 },
);

// The password check here has the sign-in page's limits: five tries a minute, and a wrong password
// counts towards the same account lock, so someone at an unlocked session can't guess it here.
export async function POST(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated || !session.userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? undefined;

  const body = await request.json().catch(() => ({}));
  const { password } = body as { password?: string };

  if (!password) {
    return NextResponse.json({ error: 'password_required', message: 'Password is required to disable MFA' }, { status: 400 });
  }

  if (isRateLimited(`mfa_disable:${session.userId}`, 5, 60_000)) {
    return NextResponse.json({ error: 'rate_limited', message: 'Too many tries. Wait a minute, then try again.' }, { status: 429 });
  }
  // A locked account is refused even with the right password, as at sign-in.
  if ((await isAccountLocked(session.userId)).locked) return tooMany();

  // Re-verify password before disabling MFA
  const user = await findAdminById(session.userId);
  if (!user || !verifyPassword(password, user.password_hash)) {
    const failed = user ? await recordFailedLogin(user.id) : { locked: false };
    await logAuthEvent({
      eventType: failed.locked ? 'admin_account_locked' : 'mfa_disable_failed',
      ipAddress: ip,
      details: JSON.stringify({ userId: session.userId, email: session.email }),
    });
    if (failed.locked) return tooMany();
    return NextResponse.json({ error: 'invalid_password', message: 'Incorrect password' }, { status: 401 });
  }

  await disableTotp(session.userId);
  // The right password: earlier slips no longer count towards the lock, as at sign-in.
  await clearFailedLogins(session.userId);

  await logAuthEvent({
    eventType: 'mfa_disabled',
    ipAddress: ip,
    details: JSON.stringify({ userId: session.userId, email: session.email }),
  });

  return NextResponse.json({ success: true });
}
