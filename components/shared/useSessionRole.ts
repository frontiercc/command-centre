// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import { sharedGet } from '@/components/shared/shared-get';
import { navAllowed, type NavKey } from '@/lib/auth/nav-catalogue';

/**
 * The signed-in person's role, for hiding a control or link they cannot use. Empty until known,
 * so anything gated on a role stays hidden while it loads. The server still decides every request.
 */
export function useSessionRole(): string {
  const [role, setRole] = useState('');
  useEffect(() => {
    sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(d => setRole(d?.authenticated ? (d.user?.role ?? '') : ''))
      .catch(() => {});
  }, []);
  return role;
}

export interface SessionAccess {
  /** The starting role. Empty until known. */
  role: string;
  /** Every page the person's role can open (Admin → Roles), or null from an older session. */
  pages: string[] | null;
  /** Whether their role has a page. False until known. */
  can: (key: NavKey) => boolean;
}

/** The signed-in person's role and the pages it has, for hiding a link they cannot use. */
export function useSessionAccess(): SessionAccess {
  const [a, setA] = useState<{ role: string; pages: string[] | null }>({ role: '', pages: null });
  useEffect(() => {
    sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(d => { if (d?.authenticated) setA({ role: d.user?.role ?? '', pages: Array.isArray(d.user?.navPages) ? d.user.navPages : null }); })
      .catch(() => {});
  }, []);
  return { ...a, can: key => a.role !== '' && navAllowed(a.role, a.pages ? { off: [], pages: a.pages } : null, key) };
}
