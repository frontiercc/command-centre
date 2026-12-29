// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { Suspense, useEffect, useState, useCallback } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import WaysPanels from '@/components/pulse/code/WaysPanels';
import CodeStatStrip, { type CodeMetricsRow } from '@/components/pulse/code/CodeStatStrip';
import CodeUserTable, { type CodeUserRow } from '@/components/pulse/code/CodeUserTable';
import { DepthPanel, ByHandPanel, type ByHand, type Who } from '@/components/pulse/MyPulsePanels';
import { CodeWorkPanel, CodeWorkMix, type CodePeriodWork, type CodeWorkMixRow } from '@/components/pulse/code/CodePulsePanels';
import type { PulsePeriod } from '@/lib/pulse/period-shape';
import type { TierNames } from '@/lib/pulse/tier-names';
import { PageBody, Toolbar, Panel, Notice, Empty, Muted, B, cx, LOAD_FAILED } from '@/components/precision/ui';
import { useVendor, useOpenAiOnly, VendorSwitch } from '@/components/shared/VendorSwitch';
import { useFigures } from '@/components/shared/useFigures';
import { DEVELOPER_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';
import { sortByLabel } from '@/lib/ui/alphabetical';

interface DeptListRow {
  department: string;
  member_count: number;
}

interface DeptDetail {
  periodWork?: CodePeriodWork | null;
  spendHidden?: boolean;
  tierWeeks?: Array<{ weekStart: number; t1: number; t2: number; t3: number }>;
  tierGrid?: Array<{ weekStart: number; t1: number; t2: number; t3: number }>;
  tierNames?: TierNames | null;
  workMix?: CodeWorkMixRow[];
  codexPresent?: boolean;
  metricsSplit?: { claude: CodeMetricsRow | null; openai: CodeMetricsRow | null } | null;
  humanTime?: ByHand | null;
  dept: string;
  metrics: CodeMetricsRow | null;
  members: CodeUserRow[];
  journeyGrid: Array<{ week: number; tier: number; count: number; provisionalCount?: number }>;
  githubRepos: { count30d: number; names30d: string[]; basis?: 'all' | 'claude' | 'openai' } | null;
}

/** The department's total would show what one or two people spent. */
const SPEND_NOTE = 'Hidden because it would show what one or two people spent. Admins and managers can see it.';
/** The period's total can be many people's and still be held back for one stretch of it. */
const PERIOD_SPEND_NOTE = 'Hidden because in part of this period only one or two people spent. Admins and managers can see it.';

function DeptContent() {
  const searchParams = useSearchParams();
  const router = useRouter();

  const [depts, setDepts] = useState<DeptListRow[]>([]);
  const [deptsLoading, setDeptsLoading] = useState(true);
  /** The view `depts` was read for. */
  const [deptsView, setDeptsView] = useState<Vendor | null>(null);
  const [detail, setDetail] = useState<DeptDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One period for the page, as on Work Pulse.
  const [period, setPeriod] = useState<PulsePeriod>('quarter');

  const [vendor, setVendor, vendorReady] = useVendor();
  const [codexPresent, setCodexPresent] = useState(false);
  const openaiOnly = useOpenAiOnly();
  const codexView = codexPresent || openaiOnly;

  const selectedDept = searchParams.get('dept') ?? '';
  // Whether the figures held are this department's in this view.
  const [state, begin] = useFigures(`${vendor}|${selectedDept}`);
  // What the switch's view covers, for the empty states.
  const viewLabel = vendor === 'openai' ? 'Codex' : codexView && vendor === 'all' ? 'coding' : 'Claude Code';
  // A department missing from the picker has no activity in this view; its
  // page is not shown, so no figure from another view stands under the name.
  const notInView = !deptsLoading && deptsView === vendor && selectedDept !== '' && !depts.some(d => d.department === selectedDept);

  // Load the department list for the dropdown
  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    let current = true; // false once another view is chosen: its answer is not this one's
    fetch(`/api/pulse/code/depts?vendor=${vendor}`)
      .then(async r => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.message || d.error || "Couldn't load this page. Try again.");
        return d;
      })
      .then(d => {
        if (!current) return;
        setDeptsView(vendor);
        setCodexPresent(!!d.codexPresent);
        const list: DeptListRow[] = d.depts ?? [];
        setDepts(list);
        if (!searchParams.get('dept') && list.length > 0) {
          const params = new URLSearchParams(searchParams.toString());
          params.set('dept', sortByLabel(list, d => d.department)[0].department);
          router.replace(`/pulse/code/dept?${params.toString()}`);
        }
      })
      .catch(e => { if (current) setError(e.message); })
      .finally(() => { if (current) setDeptsLoading(false); });
    return () => { current = false; };
  }, [vendor, vendorReady, period]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadDept = useCallback((dept: string) => {
    if (!vendorReady) return; // the saved view is read after the page loads
    if (!dept) return;
    const request = begin(`${vendor}|${dept}`);
    setDetailLoading(true);
    // A refusal (no department assigned, or another department) shows the
    // server's message; storing it as the department's data would crash the
    // page.
    fetch(`/api/pulse/code/dept/${encodeURIComponent(dept)}?vendor=${vendor}&period=${period}`)
      .then(async r => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(d.message || (r.status === 403 ? 'You can only view your own department.' : d.error) || "Couldn't load this page. Try again.");
        return d;
      })
      .then(d => { if (request.current()) { setError(null); setDetail(d); request.ready(); } })
      .catch(e => { if (request.current()) { setDetail(null); setError(e.message); request.failed(); } })
      .finally(() => { if (request.current()) setDetailLoading(false); });
  }, [vendor, vendorReady, period, begin]);

  useEffect(() => {
    if (selectedDept) loadDept(selectedDept);
  }, [selectedDept, loadDept]);

  const who = (dept: string): Who => ({ you: false, name: dept });

  const handleSelect = (dept: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('dept', dept);
    router.push(`/pulse/code/dept?${params.toString()}`);
  };

  return (
    <>
      <TopBar
        title="Developer Pulse: Departments"
        subtitle={selectedDept ? `Department ${openaiOnly ? 'Codex' : codexPresent ? 'coding' : 'Claude Code'} activity · ${selectedDept}` : 'Select a department'}
      />
      <PageBody className="dash-compact">
        {/* Department picker (top-left) */}
        <Toolbar
          left={
            deptsLoading ? (
              <span className="block h-8 w-64 bg-[#F2F2F2] rounded-[10px] animate-pulse" />
            ) : (
              <select
                aria-label="Department"
                value={selectedDept}
                onChange={e => handleSelect(e.target.value)}
                className={cx(B.select, 'min-w-[240px] text-[14px]')}
              >
                {depts.length === 0 && !notInView && <option value="">No departments with {viewLabel} activity</option>}
                {notInView && <option value={selectedDept}>{selectedDept} · no {viewLabel} activity</option>}
                {sortByLabel(depts, d => d.department).map(d => (
                  <option key={d.department} value={d.department}>
                    {d.department} · {d.member_count} {d.member_count === 1 ? 'person' : 'people'}
                  </option>
                ))}
              </select>
            )
          }
        >
          <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={codexPresent} labels={DEVELOPER_PULSE_VENDOR_LABELS} />
        </Toolbar>

        {error && <Notice tone="error">{error}</Notice>}
        {(detailLoading || (selectedDept && state === 'loading')) && <LoadingSpinner />}

        {!detailLoading && notInView && (
          <Empty title={`No ${viewLabel} activity in ${selectedDept}`}>
            {depts.length > 0 ? 'Choose a department from the list, or switch view.' : 'Switch view to see other activity.'}
          </Empty>
        )}

        {!detailLoading && !notInView && state === 'ready' && detail && (
          <>
            {detail.periodWork ? (
              <CodeWorkPanel
                w={detail.periodWork}
                spendNote={PERIOD_SPEND_NOTE}
                who={who(detail.dept)}
                period={period}
                onPeriod={setPeriod}
                product={openaiOnly ? 'Codex' : codexPresent && vendor === 'all' ? 'Claude Code and Codex' : vendor === 'openai' ? 'Codex' : 'Claude Code'}
              />
            ) : <Panel title={`${detail.dept}'s coding work`}><Muted>{LOAD_FAILED}</Muted></Panel>}

            {(detail.tierGrid?.length ?? 0) > 0 && (
              <DepthPanel
                weeks={detail.tierWeeks ?? []}
                grid={detail.tierGrid ?? []}
                end={Math.floor(Date.now() / 1000)}
                names={detail.tierNames ?? undefined}
                title={`Is ${detail.dept}'s work getting deeper?`}
                subject={`${detail.dept} ran`}
                whose={`${detail.dept}'s`}
                unit="session"
              />
            )}

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <CodeWorkMix rows={detail.workMix ?? []} who={who(detail.dept)} names={detail.tierNames ?? undefined} />
              <ByHandPanel h={detail.humanTime} who={who(detail.dept)} tool={openaiOnly || vendor === 'openai' ? 'Codex' : codexPresent && vendor === 'all' ? 'AI' : 'Claude Code'} />
            </div>

            <WaysPanels subject={{ kind: 'dept', name: detail.dept }} vendor={codexView ? vendor : 'claude'} />

            <CodeStatStrip metrics={detail.metrics} githubRepos={detail.githubRepos} view={codexView ? vendor : 'claude'} split={detail.metricsSplit} spendHidden={detail.spendHidden} spendNote={SPEND_NOTE} />

            <Panel title="Members" subtitle="30 days" flush>
              <CodeUserTable users={detail.members} showDepartment={false} githubBasis={detail.githubRepos?.basis ?? 'all'} />
            </Panel>
          </>
        )}
      </PageBody>
    </>
  );
}

export default function CodePulseDeptPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <DeptContent />
    </Suspense>
  );
}
