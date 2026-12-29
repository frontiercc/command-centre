// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// app/pulse/code/value/page.tsx
'use client';

import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { formatCurrency, FigureGrid } from '@/components/pulse/code/CodeStatStrip';
import { PageBody, Panel, PanelFoot, Figure, Tag, Notice, Empty, Muted, Toolbar, Bar } from '@/components/precision/ui';
import { useVendor, useOpenAiOnly, VendorSwitch } from '@/components/shared/VendorSwitch';
import { useFigures } from '@/components/shared/useFigures';
import { assumptionWords } from '@/lib/pulse/code/value';
import { DEVELOPER_PULSE_VENDOR_LABELS, type Vendor } from '@/lib/dashboard/vendor';

interface ResolvedField { value: number; provenance: 'from_data' | 'default' | 'edited'; }
interface ObservedLift { liftPct: number; highWeeks: number; lowWeeks: number }
interface TimeSavedRow { label: string; count: number; minutesEach: number; hours: number; windowDays: number | null }
interface TimeSaved { totalHours: number; rows: TimeSavedRow[] }
interface ValueData {
  enabled: boolean;
  vendor?: Vendor;
  codexPresent?: boolean;
  calibrations?: { teamSize: ResolvedField; liftPct: ResolvedField; loadedComp: ResolvedField; codingHrs: ResolvedField; annualSpend: ResolvedField };
  estimate?: { hasData: boolean; valueAnnual: number; timeRecoveredHours: number; netValue: number; returnMultiple: number | null };
  /** PRs and engaged hours are Claude Code's telemetry: null on the Codex view, which sends none. */
  measured?: { spend30d: number; annualSpend: number; activeUsers: number; commitCount: number; prCount: number | null; sessionCount: number; engagedHours: number | null; costPerCommit: number | null; costPerPr: number | null; costPerSession: number | null; costPerEngagedHour: number | null; metricsWindowDays: number | null };
  observedLift?: ObservedLift | null;
  timeSaved?: TimeSaved | null;
  /** Claude Code and Codex apart; null while Codex is absent or hidden. */
  split?: {
    claudeCode: { spend30d: number; commitCount: number; activeUsers: number };
    codex: { spend30d: number | null; commitCount: number | null; activeUsers: number | null; unpricedModels: string[] };
  } | null;
}

const PROV_LABEL: Record<ResolvedField['provenance'], string> = { from_data: 'From your data', default: 'Default', edited: 'Edited' };

/** A calibration's source as a tag: from your data in the measured tag, set by hand or left at the default in grey. */
function ProvenanceTag({ p }: { p: ResolvedField['provenance'] }) {
  return <Tag tone={p === 'from_data' ? 'measured' : 'neutral'}>{PROV_LABEL[p]}</Tag>;
}

function fmtHours(h: number) { return `${Math.round(h).toLocaleString('en-GB')} hrs`; }

export default function CodeValuePage() {
  const [data, setData] = useState<ValueData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showFormula, setShowFormula] = useState(false);
  // The All / Claude / Codex switch, remembered across the Pulse pages.
  const [vendor, setVendor, vendorReady] = useVendor();
  const openaiOnly = useOpenAiOnly();
  // Whether the figures held are the chosen view's.
  const [state, begin] = useFigures(vendor);

  useEffect(() => {
    // The saved view is read after the page loads, so wait for it rather than load twice.
    if (!vendorReady) return;
    const request = begin(vendor);
    setError(null);
    fetch(`/api/pulse/code/value?vendor=${vendor}`)
      .then(async r => { if (!r.ok) throw new Error((await r.json()).error || "Couldn't load this page. Try again."); return r.json(); })
      .then(d => { if (request.current()) { setData(d); request.ready(); } })
      .catch(e => { if (request.current()) { setError(e.message); request.failed(); } });
  }, [vendor, vendorReady, begin]);

  if (!data && state === 'loading') return <LoadingSpinner />;

  const e = data?.estimate;
  const me = data?.measured;
  const cal = data?.calibrations;
  const hasData = !!e?.hasData && !!me;
  const codexPresent = data?.codexPresent ?? false;
  const codexView = vendor === 'openai' && (codexPresent || openaiOnly);
  const notMeasured = 'Not measured';

  const heroCells = [
    { label: 'Value (annual)', value: e ? formatCurrency(e.valueAnnual) : 'Not estimated' },
    { label: 'Return', value: e?.returnMultiple != null ? `${e.returnMultiple.toFixed(0)}×` : 'Not estimated' },
    { label: 'Net value', value: e ? formatCurrency(e.netValue) : 'Not estimated' },
    { label: 'Time recovered a year', value: e ? fmtHours(e.timeRecoveredHours) : 'Not estimated' },
  ];

  return (
    <>
      <TopBar title="Developer Pulse: Value" subtitle="An estimate of value from an industry benchmark, beside what is measured" />
      <PageBody>
        {(codexPresent || vendor !== 'all') && !openaiOnly && (
          <Toolbar>
            <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={codexPresent} labels={DEVELOPER_PULSE_VENDOR_LABELS} />
          </Toolbar>
        )}
        {codexPresent && vendor !== 'all' && !openaiOnly && (
          <p className="m-0 -mt-2 text-[13px] text-[#8F8F8F]">
            Showing {vendor === 'openai' ? 'Codex only. Codex sends no pull requests or engaged time, so those, and the costs per pull request and per engaged hour, are not measured here' : 'Claude Code only'}.
          </p>
        )}
        {/* Figures read for another view are never shown under this one's name. */}
        {state === 'loading' ? (
          <LoadingSpinner />
        ) : error ? (
          <Notice tone="error">{error}</Notice>
        ) : data && !data.enabled ? (
          <Empty title="The Value view is turned off">An administrator can enable it in Admin → Developer Pulse → Value.</Empty>
        ) : !hasData ? (
          // Not enough measured work yet: every panel keeps its place and says so.
          <>
            {[
              ['Industry benchmark model', 'judged', 'Estimate'],
              ['Time saved', 'judged', 'Estimate'],
              ['Observed signal', 'judged', 'Beta'],
              ['Spend and output', 'measured', 'Measured'],
              ['Unit economics', 'measured', 'Measured'],
              ['Calibrations', null, null],
            ].map(([title, tone, tag]) => (
              <Panel key={title} title={title} right={tag ? <Tag tone={tone as 'judged' | 'measured'}>{tag}</Tag> : undefined}>
                <Muted>Not enough measured coding work yet. These fill in as your team uses {codexView ? 'Codex' : 'Claude Code'} more.</Muted>
              </Panel>
            ))}
          </>
        ) : (
          <>
            {/* Estimate hero — violet */}
            <Panel title="Industry benchmark model" subtitle="Annualised" right={<Tag tone="judged">Estimate</Tag>} flush>
              <FigureGrid cols={4}>
                {heroCells.map(c => <Figure key={c.label} label={c.label} value={c.value} tone="judged" />)}
              </FigureGrid>
              <div className="px-4 py-2.5 border-t border-[#F2F2F2] flex flex-col items-start gap-1.5">
                {cal && <Muted>{assumptionWords(cal)}</Muted>}
                <button
                  type="button"
                  onClick={() => setShowFormula(s => !s)}
                  aria-expanded={showFormula}
                  className="text-[13px] font-medium text-[#1F6F8B] hover:underline"
                >
                  How this is calculated {showFormula ? '▾' : '▸'}
                </button>
                {showFormula && cal && (
                  <p className="m-0 mt-2 text-[13px] leading-[1.6] text-[#666666]">
                    Value = team size ({cal.teamSize.value.toLocaleString('en-GB')}) × productivity lift ({cal.liftPct.value}%) × loaded cost per developer ({formatCurrency(cal.loadedComp.value)}).
                    Recovered coding hours are valued at the full loaded cost spread over coding hours only (the aggressive end of the estimate), so the figure
                    scales with headcount and the benchmark lift, not with the coding-hours input. Productivity lift is an industry benchmark; adjust it to your own
                    measurement in Admin → Developer Pulse → Value. Spend excludes unpriced models.
                  </p>
                )}
              </div>
            </Panel>

            {/* Time Saved (bottom-up estimate) — violet, a second method sitting beside the top-down one */}
            {data?.timeSaved != null ? (
              <Panel title="Time saved" subtitle={data.timeSaved.rows.some(r => r.windowDays != null) ? `Measured work, last ${data.timeSaved.rows.find(r => r.windowDays != null)!.windowDays} days` : 'Measured work'} right={<Tag tone="judged">Estimate</Tag>} flush>
                <div className="p-4 flex flex-col gap-1.5">
                  <span className="text-[24px] leading-7 font-semibold tracking-[-0.02em] tabular-nums text-[#1F6F8B]">
                    ~{Math.round(data.timeSaved.totalHours).toLocaleString('en-GB')} hours
                  </span>
                  <span className="text-[13px] text-[#8F8F8F]">from the pull requests and commits counted below</span>
                </div>
                <ul className="m-0 p-0 list-none">
                  {/* Largest share first; each bar is the row's share of the total hours. */}
                  {[...data.timeSaved.rows].sort((a, b) => b.hours - a.hours).map(r => (
                    <li key={r.label} className="px-4 py-2 border-t border-[#F2F2F2] flex flex-col gap-1">
                      <div className="flex items-baseline gap-3 text-[14px] text-[#4D4D4D] tabular-nums">
                        <span className="min-w-0">{r.count.toLocaleString('en-GB')} {r.label} × {r.minutesEach} min{r.windowDays != null ? ` · last ${r.windowDays} days` : ''}</span>
                        <span className="ml-auto text-[13px] text-[#8F8F8F] whitespace-nowrap">≈{fmtHours(r.hours)}</span>
                      </div>
                      <Bar pct={data.timeSaved!.totalHours > 0 ? (r.hours / data.timeSaved!.totalHours) * 100 : 0} />
                    </li>
                  ))}
                </ul>
                <PanelFoot>
                  Coding work only: pull requests and commits{data.split ? ' from Claude Code and Codex' : ''} × your minutes-per-task assumptions. Claude Cowork and Claude Chat work is on Work Pulse. Assumptions are editable in Admin → Developer Pulse → Value.
                </PanelFoot>
              </Panel>
            ) : <Panel title="Time saved" right={<Tag tone="judged">Estimate</Tag>}><Muted>No pull requests or commits measured yet.</Muted></Panel>}

            {/* Observed signal (beta) — violet, correlation only, shown beside (never mixed into) the benchmark headline */}
            {data?.observedLift != null ? (
              <Panel title="Observed signal" right={<Tag tone="judged">Beta</Tag>}>
                <div className="flex flex-col gap-2">
                  <p className="m-0 text-[20px] leading-7 font-semibold tabular-nums text-[#1F6F8B]">
                    {data.observedLift.liftPct >= 0 ? '+' : ''}{Math.round(data.observedLift.liftPct * 100)}% commits in the weeks with most Claude Code use
                  </p>
                  <p className="m-0 text-[13px] leading-[1.6] text-[#666666]">
                    Commits made with Claude Code per week, in the {data.observedLift.highWeeks} weeks when people spent most time working with it against the {data.observedLift.lowWeeks} weeks when they spent least, across the last 8 complete weeks.
                    {' '}This is a <span className="font-semibold">correlation, not causation</span>.
                  </p>
                </div>
              </Panel>
            ) : <Panel title="Observed signal" right={<Tag tone="judged">Beta</Tag>}><Muted>{codexView ? "Codex doesn't send this." : 'Needs more weeks of measured work to compare.'}</Muted></Panel>}

            {/* Measured anchor — blue (Claude Code plus Codex when shown, each part under the figure) */}
            <Panel title="Spend and output" right={<Tag tone="measured">Measured</Tag>} flush>
              <div className="px-4 pt-3">
                <Muted>{me!.metricsWindowDays ? `Last ${me!.metricsWindowDays} days` : 'Last 30 days'}{data?.split ? ', Claude Code and Codex' : ''}. Spend is measured tokens at list price.</Muted>
              </div>
              <FigureGrid cols={5}>
                {[
                  {
                    label: 'Spend · 30 days', value: formatCurrency(me!.spend30d),
                    sub: data?.split
                      ? `Claude Code ${formatCurrency(data.split.claudeCode.spend30d)} · Codex ${data.split.codex.spend30d === null ? 'not priced' : formatCurrency(data.split.codex.spend30d)}`
                      : undefined,
                  },
                  {
                    label: 'Active coding users', value: me!.activeUsers.toLocaleString('en-GB'),
                    sub: data?.split
                      ? `Claude Code ${data.split.claudeCode.activeUsers.toLocaleString('en-GB')} · Codex ${data.split.codex.activeUsers === null ? 'not measured' : data.split.codex.activeUsers.toLocaleString('en-GB')}${data.split.claudeCode.activeUsers + (data.split.codex.activeUsers ?? 0) > me!.activeUsers ? ', some use both' : ''}`
                      : undefined,
                  },
                  {
                    label: 'Commits', value: me!.commitCount.toLocaleString('en-GB'),
                    sub: data?.split
                      ? `Claude Code ${data.split.claudeCode.commitCount.toLocaleString('en-GB')} · Codex ${data.split.codex.commitCount === null ? 'not measured' : data.split.codex.commitCount.toLocaleString('en-GB')}`
                      : undefined,
                  },
                  { label: 'Pull requests opened', value: me!.prCount === null ? notMeasured : me!.prCount.toLocaleString('en-GB') },
                  { label: 'Engaged hours', value: me!.engagedHours === null ? notMeasured : fmtHours(me!.engagedHours) },
                ].map(c => <Figure key={c.label} label={c.label} value={c.value} sub={c.sub} tone="measured" />)}
              </FigureGrid>
              {data?.split && data.split.codex.unpricedModels.length > 0 && (
                <PanelFoot>Codex spend leaves out models with no rate: {data.split.codex.unpricedModels.join(', ')}.</PanelFoot>
              )}
            </Panel>

            {/* §5c: Unit economics — the language finance speaks, fully measured (blue). */}
            <Panel title="Unit economics" right={<Tag tone="measured">Measured</Tag>} flush>
              <div className="px-4 pt-3">
                <Muted>What each unit of shipped work costs in {codexView ? 'Codex' : data?.split ? 'Claude Code and Codex' : 'Claude Code'} spend{me!.metricsWindowDays ? `, over the latest ${me!.metricsWindowDays}-day window` : ''}.{codexView ? ' Codex sends no pull requests or engaged time, so those two are not measured.' : data?.split ? " Cost per PR and spend per engaged hour are Claude Code's alone: Codex sends no pull requests or engaged time." : ''}</Muted>
              </div>
              <FigureGrid cols={4}>
                {[
                  { label: 'Cost per commit', value: me!.costPerCommit == null ? notMeasured : formatCurrency(me!.costPerCommit) },
                  { label: 'Cost per PR', value: me!.costPerPr == null ? notMeasured : formatCurrency(me!.costPerPr) },
                  { label: 'Spend per engaged hour', value: me!.costPerEngagedHour == null ? notMeasured : formatCurrency(me!.costPerEngagedHour) },
                  { label: 'Cost per session', value: me!.costPerSession == null ? notMeasured : formatCurrency(me!.costPerSession) },
                ].map(c => <Figure key={c.label} label={c.label} value={c.value} tone="measured" />)}
              </FigureGrid>
            </Panel>

            {/* Calibrations — read-only */}
            {cal && (
              <Panel title="Calibrations" subtitle="Set by an administrator in Admin → Developer Pulse → Value" flush>
                <FigureGrid cols={5}>
                  {[
                    { label: 'Team size', f: cal.teamSize, fmt: (v: number) => v.toLocaleString('en-GB') },
                    { label: 'Productivity lift', f: cal.liftPct, fmt: (v: number) => `${v}%` },
                    { label: 'Loaded cost per developer', f: cal.loadedComp, fmt: (v: number) => formatCurrency(v) },
                    { label: 'Coding hrs / week', f: cal.codingHrs, fmt: (v: number) => String(v) },
                    { label: 'Annual spend', f: cal.annualSpend, fmt: (v: number) => formatCurrency(v) },
                  ].map(c => (
                    <Figure key={c.label} label={c.label} value={c.fmt(c.f.value)} sub={<ProvenanceTag p={c.f.provenance} />} />
                  ))}
                </FigureGrid>
              </Panel>
            )}
          </>
        )}
      </PageBody>
    </>
  );
}
