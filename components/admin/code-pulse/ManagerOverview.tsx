// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Overview tab, for a manager or a role given the page: the module's figures and
// Generate briefing, as Admin → Work Pulse has. The settings are for admins (OverviewTab).
import { useEffect, useState } from 'react';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import CodeBriefingCard from '@/components/pulse/code/CodeBriefingCard';
import { getJson } from '@/components/admin/load-settings';
import ModuleStatus from './ModuleStatus';
import type { GithubData } from './useGithubOverlay';

export default function ManagerOverview() {
  const [loading, setLoading] = useState(true);
  const [briefings, setBriefings] = useState<number | null>(null);
  const [data, setData] = useState<GithubData | null>(null);

  useEffect(() => {
    // Each load handles its own failure, so one failing does not affect the other.
    Promise.all([
      getJson<{ briefings: number }>('/api/pulse/code/classifier').then(d => setBriefings(d.briefings)).catch(() => {}),
      getJson<GithubData>('/api/pulse/code/github').then(setData).catch(() => {}),
    ]).finally(() => setLoading(false));
  }, []);

  if (loading) return <LoadingSpinner />;
  return (
    <div className="flex flex-col gap-4">
      <ModuleStatus briefings={briefings} data={data} />
      <CodeBriefingCard />
    </div>
  );
}
