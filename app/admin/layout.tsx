// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useOpenAiOnly } from '@/components/shared/VendorSwitch';
import { sharedGet } from '@/components/shared/shared-get';
import { NAV_PAGES, navKeyForPath } from '@/lib/auth/nav-catalogue';

const adminNavItems = [
  { href: '/admin/overview', label: 'Overview' },
  { href: '/admin/users', label: 'User Insights' },
  { href: '/admin/ingestion', label: 'Ingestion' },
  { href: '/admin/security', label: 'Access & Keys' },
  { href: '/admin/roles', label: 'Roles' },
  { href: '/admin/risk', label: 'Risk Scoring' },
  { href: '/admin/subagents', label: 'Claude Sub Agents' },
  { href: '/admin/intent', label: 'Intent Detection' },
  { href: '/admin/pulse', label: 'Work Pulse' },
  { href: '/admin/code-pulse', label: 'Developer Pulse' },
  { href: '/admin/use-cases', label: 'Use Cases' },
  { href: '/admin/ask', label: 'Ask the data' },
  { href: '/admin/cost-centres', label: 'Cost Centres' },
  { href: '/admin/compliance', label: 'Compliance' },
  { href: '/admin/access-audit', label: 'Access Audit' },
  { href: '/admin/files', label: 'Files' },
  { href: '/admin/data', label: 'Data' },
  { href: '/admin/system', label: 'System' },
];

/** Where to send someone whose role doesn't include this Admin page: one it does include. */
function pageTheyHave(role: string, mine: string[], pages: string[] | null): string {
  if (mine[0]) return mine[0];
  const own = role === 'code' ? '/pulse/code/me' : '/pulse/me';
  if (!pages) return own;
  return [own, '/pulse/code/me', ...NAV_PAGES.map(p => p.href)].find(href => href && pages.includes(navKeyForPath(href) ?? '')) ?? own;
}

const authPages = ['/admin/login', '/admin/setup', '/admin/reset-password'];

interface AdminUser {
  username: string;
  role: string;
}

/** Waiting items for the Work Pulse badge, asked for only when that page is in the menu. */
function usePulsePendingCount(shown: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!shown) return;
    sharedGet('/api/pulse/capabilities')
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(d => setCount(d.pendingCount ?? 0))
      .catch(() => {});
  }, [shown]);
  return count;
}

/** The Admin pages a role other than Admin can be given (lib/auth/nav-catalogue.ts). */
const ADMIN_PAGES = [['admin.pulse', '/admin/pulse'], ['admin.code', '/admin/code-pulse']] as const;

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AdminUser | null>(null);
  const [loading, setLoading] = useState(true);
  /** For anyone but an admin, the Admin pages their role has. */
  const [openPages, setOpenPages] = useState<string[]>([]);
  const [accessDenied, setAccessDenied] = useState(false);
  const pulsePendingCount = usePulsePendingCount(user?.role === 'admin' || openPages.includes('/admin/pulse'));
  // Only OpenAI connected: Claude Sub Agents can never have anything to show.
  const openaiOnly = useOpenAiOnly();
  const navItems = openaiOnly ? adminNavItems.filter(i => i.href !== '/admin/subagents') : adminNavItems;

  const isAuthPage = authPages.some(p => pathname === p || pathname.startsWith(p + '/'));

  useEffect(() => {
    if (isAuthPage) {
      setLoading(false);
      return;
    }

    sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(data => {
        if (data.setupNeeded) {
          router.push('/admin/setup');
        } else if (!data.authenticated) {
          router.push(`/admin/login?from=${encodeURIComponent(pathname)}`);
        } else if (data.user?.role !== 'admin') {
          const role = data.user?.role;
          // Anyone else opens only Admin → Work Pulse and Admin → Developer Pulse, when their role has
          // them (Admin → Roles); managers have both unless they are switched off.
          const pages: string[] | null = Array.isArray(data.user?.navPages) ? data.user.navPages : null;
          const mine = ADMIN_PAGES.filter(([key]) => (pages ? pages.includes(key) : role === 'manager')).map(([, href]) => href);
          if (mine.some(href => pathname === href || pathname.startsWith(href + '/'))) {
            setOpenPages(mine);
            setUser({ username: data.user.email, role });
            setLoading(false);
          } else {
            setAccessDenied(true);
            setLoading(false);
            setTimeout(() => router.replace(pageTheyHave(role, mine, pages)), 2500);
          }
        } else {
          setUser({ username: data.user.email, role: data.user.role });
          setLoading(false);
        }
      })
      .catch(() => {
        router.push(`/admin/login?from=${encodeURIComponent(pathname)}`);
      });
  }, [pathname, isAuthPage, router]);

  // Auth pages render without admin chrome
  if (isAuthPage) {
    return <>{children}</>;
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen text-[#8F8F8F] text-[14px]">
        Loading...
      </div>
    );
  }

  if (accessDenied) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="text-center max-w-sm px-6">
          <div className="w-10 h-10 rounded-full bg-[#FFF1E0] flex items-center justify-center mx-auto mb-4">
            <svg className="w-5 h-5 text-[#B54708]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
          </div>
          <h2 className="m-0 mb-1.5 text-[#0A0A0A] text-[16px] font-semibold">Your role doesn&apos;t include this page</h2>
          <p className="m-0 mb-1 text-[#666666] text-[14px]">Ask an admin if you need it.</p>
          <p className="m-0 text-[#8F8F8F] text-[13px]">Taking you to a page you have&hellip;</p>
        </div>
      </div>
    );
  }

  // Not authenticated and not on auth page — redirect in progress
  if (!user) {
    return null;
  }

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(href + '/');
  const visibleNav = navItems.filter(item => user.role === 'admin' || openPages.includes(item.href));

  return (
    <div className="flex flex-col md:flex-row min-h-screen">
      {/* Phones: the admin sections as a drop-down, so the menu doesn't take half the screen. */}
      <div className="md:hidden px-4 pt-3 pb-1 bg-white border-b border-[#EAEAEA]">
        <label className="flex items-center gap-2 text-[13px] text-[#666666]">
          <span>Admin</span>
          <select
            className="flex-1 min-w-0 text-[14px] px-2 py-1.5 rounded-[10px] border border-[#DADADA] bg-white text-[#0A0A0A]"
            value={visibleNav.find(i => isActive(i.href))?.href ?? ''}
            onChange={e => { if (e.target.value) router.push(e.target.value); }}
            aria-label="Admin section"
          >
            {!visibleNav.some(i => isActive(i.href)) && <option value="">Choose a section</option>}
            {visibleNav.map(item => (
              <option key={item.href} value={item.href}>
                {item.label}{item.href === '/admin/pulse' && pulsePendingCount > 0 ? ` (${pulsePendingCount})` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>
      {/* Admin sub-navigation sidebar: a light settings panel, deliberately
          distinct from the dark main sidebar so the two do not read as one
          over-wide block. */}
      <aside className="hidden md:flex w-[196px] bg-white border-r border-[#EAEAEA] flex-col flex-shrink-0" aria-label="Admin">
        <div className="px-4 pt-4 pb-2">
          <h2 className="m-0 text-[12px] font-medium text-[#8F8F8F]">Admin</h2>
        </div>

        <nav className="flex-1 px-2 pb-4 flex flex-col gap-px">
          {visibleNav.map(item => (
            <Link
              key={item.href}
              href={item.href}
              className={`flex items-center justify-between px-2 py-[5px] rounded-[10px] text-[14px] ${
                isActive(item.href)
                  ? 'bg-[#EDEDED] text-[#0A0A0A] font-medium'
                  : 'text-[#4D4D4D] hover:bg-[#F0F0F0] hover:text-[#0A0A0A]'
              }`}
            >
              <span>{item.label}</span>
              {item.href === '/admin/pulse' && pulsePendingCount > 0 && (
                <span className="text-[12px] font-semibold bg-[#1F6F8B] text-white px-1.5 rounded-full min-w-[18px] h-[18px] inline-flex items-center justify-center tabular-nums">
                  {pulsePendingCount}
                </span>
              )}
            </Link>
          ))}
        </nav>
      </aside>

      {/* Main content */}
      <main className="flex-1 min-w-0 overflow-auto">
        {children}
      </main>
    </div>
  );
}
