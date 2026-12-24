// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Shows a short notice instead of a page whose sidebar item is switched off for
// the visitor's role (Admin → Roles). The page's own API routes refuse such a
// visitor too (lib/auth/nav-access.ts); this only spares them a page of empty
// boxes. A page the visitor's starting role never reaches keeps its own
// handling, exactly as before.
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { sharedGet } from '@/components/shared/shared-get';
import { isBaseRole, navKeyForPath, navPage } from '@/lib/auth/nav-catalogue';
import { PageBody, Notice } from '@/components/precision/ui';
import TopBar from '@/components/layout/TopBar';

export default function NavGuard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [pages, setPages] = useState<string[] | null>(null);
  const [role, setRole] = useState('');

  useEffect(() => {
    let live = true;
    sharedGet('/api/admin/session').then(r => r.json()).then((s: { authenticated?: boolean; user?: { role?: string; navPages?: string[] | null } }) => {
      if (!live || !s?.authenticated) return;
      setRole(s.user?.role ?? '');
      setPages(Array.isArray(s.user?.navPages) ? s.user.navPages : null);
    }).catch(() => { /* the page's own handling applies */ });
    return () => { live = false; };
  }, []);

  const key = navKeyForPath(pathname);
  const page = key ? navPage(key) : undefined;
  // Only a page switched off from the starting role's own: a page the role never
  // had keeps its own handling, as before.
  const blocked = !!page && !!pages && role !== 'admin' && isBaseRole(role)
    && page.bases.includes(role) && !pages.includes(page.key);

  if (!blocked) return <>{children}</>;
  return (
    <>
      <TopBar title={page!.label} />
      <PageBody>
        <Notice tone="info" title="Your role doesn't include this page.">
          Ask an admin if you need it.
        </Notice>
      </PageBody>
    </>
  );
}
