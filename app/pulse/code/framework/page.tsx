// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// app/pulse/code/framework/page.tsx
'use client';

import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { FrameworkBoxCard } from '@/components/pulse/code/FrameworkBoxCard';
import { FigureGrid } from '@/components/pulse/code/CodeStatStrip';
import type { FrameworkBox } from '@/lib/pulse/code/framework';
import type { DxFrameworkResult } from '@/lib/pulse/code/dx-framework';
import { PageBody, Toolbar, Panel, Figure, Tag, Notice, Empty, Muted } from '@/components/precision/ui';
import { useVendor, useOpenAiOnly, VendorSwitch } from '@/components/shared/VendorSwitch';
import { useFigures } from '@/components/shared/useFigures';
import { DEVELOPER_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';

interface Envelope {
  enabled: boolean;
  /** The view the figures are for (Claude until Codex data exists and is shown). */
  vendor?: Vendor;
  codexPresent?: boolean;
  hasData?: boolean;
  boxes?: FrameworkBox[];
  spendContext?: { spendUsd: number | null; autonomyRatio: number | null };
  dx?: DxFrameworkResult;
}

export default function FrameworkPage() {
  const [data, setData] = useState<Envelope | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vendor, setVendor, vendorReady] = useVendor();
  const openaiOnly = useOpenAiOnly();
  // Whether the figures held are the chosen view's.
  const [state, begin] = useFigures(vendor);

  useEffect(() => {
    if (!vendorReady) return; // the saved view is read after the page loads
    const request = begin(vendor);
    fetch(`/api/pulse/code/framework?vendor=${vendor}`)
      .then(async r => { if (!r.ok) throw new Error((await r.json()).error || "Couldn't load this page. Try again."); return r.json(); })
      .then(d => { if (request.current()) { setData(d); request.ready(); } })
      .catch(e => { if (request.current()) { setError(e.message || 'Failed to load'); request.failed(); } });
  }, [vendor, vendorReady, begin]);

  if (!data && state === 'failed') return (
    <>
      <TopBar title="Dev Framework Alignment" />
      <PageBody><Notice tone="error">{error}</Notice></PageBody>
    </>
  );
  if (!data) return <><TopBar title="Dev Framework Alignment" /><LoadingSpinner /></>;

  if (!data.enabled) return (
    <>
      <TopBar title="Dev Framework Alignment" subtitle="DORA · SPACE · DX Core 4" />
      <PageBody>
        <Empty title="This view is turned off">Enable it in Admin → Developer Pulse → Framework.</Empty>
      </PageBody>
    </>
  );

  const isMock = data.dx?.source === 'mock';
  const view: Vendor = data.vendor ?? 'claude';
  const telemetry = view === 'openai' ? 'Codex' : view === 'all' ? 'Claude Code and Codex' : 'Claude Code';

  return (
    <>
      <TopBar title="Dev Framework Alignment" subtitle={`How Command Centre's ${telemetry} signals map onto DORA · SPACE · DX Core 4`} />
      <PageBody>
        {/* Honesty legend */}
        <Toolbar
          left={
            <span className="flex flex-wrap items-center gap-2">
              <span>How to read the tags:</span>
              <Tag tone="measured">Measured</Tag>
              <Tag>Proxy</Tag>
              <Tag tone="judged">AI-judged</Tag>
              <Tag tone="judged">AI-specific (outside the frameworks)</Tag>
              <Tag>Not captured here</Tag>
            </span>
          }
        >
          <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={!!data.codexPresent} labels={DEVELOPER_PULSE_VENDOR_LABELS} />
        </Toolbar>
        {/* Figures read for another view are never shown under this one's name. */}
        {state !== 'ready' ? (state === 'failed' ? <Notice tone="error">{error}</Notice> : <LoadingSpinner />) : (<>
        {data.codexPresent && view !== 'all' && !openaiOnly && (
          <p className="m-0 -mt-2 text-[13px] text-[#8F8F8F]">Showing {view === 'openai' ? 'Codex' : 'Claude Code'} only.</p>
        )}
        <div className="max-w-3xl">
          <Muted>
            These are the AI-contribution slice of your delivery frameworks, measured from {telemetry} telemetry.
            They inform, but do not replace, your DORA and DX Core 4 numbers, and imply no causation.
          </Muted>
        </div>

        {isMock && (
          <Notice tone="info" title={<Tag>Demo data</Tag>}>
            Illustrative getDX overlay; connect a real DX workspace to show live numbers.
          </Notice>
        )}

        {!data.hasData && (
          <Notice tone="info">
            Not enough measured data yet. The crosswalk below will fill in as {telemetry} telemetry accrues.
          </Notice>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {data.boxes?.map(b => <FrameworkBoxCard key={b.dimension} box={b} />)}
        </div>

        {/* Optional DX overlay (real framework numbers) */}
        {data.dx?.data ? (
          <Panel
            title="Your DX numbers"
            right={isMock ? <Tag>Demo data</Tag> : undefined}
            flush
          >
            <div className="px-4 pt-3 text-[13px] font-medium text-[#666666]">DORA</div>
            <FigureGrid cols={4}>
              <Figure label="Deploy freq / wk" value={data.dx.data.dora.deploymentFrequencyPerWeek} />
              <Figure label="Lead time (h)" value={data.dx.data.dora.leadTimeHours} />
              <Figure label="Change-failure %" value={`${data.dx.data.dora.changeFailureRatePct}%`} />
              <Figure label="Restore (h)" value={data.dx.data.dora.timeToRestoreHours} />
            </FigureGrid>
            <div className="px-4 pt-3 text-[13px] font-medium text-[#666666] border-t border-[#F2F2F2]">DX Core 4 and DXI</div>
            <FigureGrid cols={5}>
              <Figure label="Speed" value={data.dx.data.dxCore4.speed} />
              <Figure label="Quality" value={data.dx.data.dxCore4.quality} />
              <Figure label="Effectiveness" value={data.dx.data.dxCore4.effectiveness} />
              <Figure label="Impact" value={data.dx.data.dxCore4.impact} />
              <Figure label="DXI" value={data.dx.data.dxi ?? 'Not measured'} />
            </FigureGrid>
          </Panel>
        ) : data.dx?.source === 'live' ? (
          // A DX key is set, so the panel shows, but the live DX connection returned nothing.
          <Panel title="Your DX numbers"><Muted>Couldn’t get your numbers from DX. The live DX connection isn’t finished yet.</Muted></Panel>
        ) : null}
        </>)}
      </PageBody>
    </>
  );
}
