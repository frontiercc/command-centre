// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Pull requests AI helped write (lib/pulse/code/github-prs.ts): their share of merged pull requests,
// how often they were closed without merging and how long they took to merge, against pull requests
// with no AI recorded, and the share by team. Follows the All / Claude / Codex switch. Measured.

import { useEffect, useState } from 'react';
import { Panel, PanelFoot, Tag, T } from '@/components/precision/ui';
import { mergeTime, type PrAssistSummary, type PrGroup } from '@/lib/pulse/code/github-pr-assist';

const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
function sum(a: PrGroup, b: PrGroup): PrGroup {
  return { merged: a.merged + b.merged, closedUnmerged: a.closedUnmerged + b.closedUnmerged, medianHoursToMerge: null };
}

export default function PrAssistPanel({ view }: { view: 'all' | 'claude' | 'openai' }) {
  const [summary, setSummary] = useState<PrAssistSummary | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    fetch('/api/pulse/code/github/prs')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((b: { summary: PrAssistSummary | null }) => { if (live) setSummary(b.summary); })
      .catch(() => { if (live) setSummary(null); });
    return () => { live = false; };
  }, []);
  if (!summary || summary.merged === 0) return null;

  const codexSeen = summary.codex.merged + summary.codex.closedUnmerged > 0;
  const name = view === 'claude' ? 'Claude Code' : view === 'openai' ? 'Codex' : codexSeen ? 'AI' : 'Claude Code';
  const lead = view === 'claude' ? summary.claude : view === 'openai' ? summary.codex : sum(summary.claude, summary.codex);
  const rows: Array<[string, PrGroup]> = [
    ...(view !== 'openai' ? [['With Claude Code', summary.claude] as [string, PrGroup]] : []),
    ...(view !== 'claude' && codexSeen ? [['With Codex', summary.codex] as [string, PrGroup]] : []),
    ['No AI recorded', summary.rest],
  ];
  const teamShare = (t: PrAssistSummary['teams'][number]) => (view === 'claude' ? t.claude : view === 'openai' ? t.codex : t.claude + t.codex);
  return (
    <Panel title={`Pull requests ${name} helped write`} subtitle={`Tracked GitHub repositories · last ${summary.windowDays} days`} right={<Tag tone="measured">Measured</Tag>} flush>
      <p className="m-0 px-3 pt-3 pb-2 text-[14px] text-[#0A0A0A]">
        <span className="text-[24px] font-semibold tabular-nums">{pct(lead.merged, summary.merged)}%</span>{' '}
        of merged pull requests had {name === 'AI' ? 'AI' : `${name}\u2019s`} help ({lead.merged.toLocaleString('en-GB')} of {summary.merged.toLocaleString('en-GB')})
      </p>
      {name === 'AI' && (
        <div className="px-3 pb-2 text-[13px] text-[#666666] leading-5 tabular-nums">
          <div>{`Claude Code: ${pct(summary.claude.merged, summary.merged)}% (${summary.claude.merged.toLocaleString('en-GB')} of ${summary.merged.toLocaleString('en-GB')})`}</div>
          <div>{`Codex: ${pct(summary.codex.merged, summary.merged)}% (${summary.codex.merged.toLocaleString('en-GB')} of ${summary.merged.toLocaleString('en-GB')})`}</div>
        </div>
      )}
      <table className={T.table}>
        <thead>
          <tr className={T.headRow}>
            <th className={T.th}>Pull requests</th>
            <th className={T.thRight}>Merged</th>
            <th className={T.thRight}>Closed without merging</th>
            <th className={T.thRight}>Typical time to merge</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, g]) => (
            <tr key={label} className={T.row}>
              <td className={T.td}>{label}</td>
              <td className={T.tdRight}>{g.merged.toLocaleString('en-GB')}</td>
              <td className={T.tdRight}>{g.merged + g.closedUnmerged > 0 ? `${pct(g.closedUnmerged, g.merged + g.closedUnmerged)}% (${g.closedUnmerged.toLocaleString('en-GB')})` : '—'}</td>
              <td className={T.tdRight}>{mergeTime(g.medianHoursToMerge)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {summary.teams.length > 0 && (
        <table className={`${T.table} mt-2`}>
          <thead>
            <tr className={T.headRow}>
              <th className={T.th}>By team</th>
              <th className={T.thRight}>Merged</th>
              <th className={T.thRight}>With {name === 'AI' ? 'AI' : name}</th>
            </tr>
          </thead>
          <tbody>
            {summary.teams.map(t => (
              <tr key={t.department} className={T.row}>
                <td className={T.td}>{t.department}</td>
                <td className={T.tdRight}>{t.merged.toLocaleString('en-GB')}</td>
                <td className={T.tdRight}>
                  {name === 'AI'
                    ? <span className="flex flex-col items-end leading-tight"><span>{`${pct(teamShare(t), t.merged)}% (${teamShare(t).toLocaleString('en-GB')})`}</span><span className="text-[12px] text-[#8F8F8F]">{`Claude Code ${t.claude.toLocaleString('en-GB')} · Codex ${t.codex.toLocaleString('en-GB')}`}</span></span>
                    : `${pct(teamShare(t), t.merged)}% (${teamShare(t).toLocaleString('en-GB')})`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <PanelFoot>The true figure may be higher: AI help is counted only where the pull request or its commits show it. Teams are the authors&apos; departments.</PanelFoot>
    </Panel>
  );
}
