// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Redirect: admin, manager and viewer → Overview (/pulse/cio), as in the menu; code → My Developer Pulse; everyone else → My Pulse
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { findValidSession } from '@/lib/db/admin-queries';
import { SESSION_COOKIE_NAME } from '@/lib/auth/admin-auth';
import { resolveAccess } from '@/lib/auth/roles';

export default async function PulseIndexPage() {
  const cookieStore = await cookies();
  const sessionId = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (sessionId) {
    const session = await findValidSession(sessionId);
    if (session) {
      // The first of these their role has (Admin → Roles).
      const { pages = [] } = await resolveAccess(session.user);
      const first = [['pulse.overview', '/pulse/cio'], ['pulse.me', '/pulse/me'], ['code.me', '/pulse/code/me']].find(([key]) => pages.includes(key));
      if (first) redirect(first[1]);
    }
  }

  redirect('/pulse/me');
}
