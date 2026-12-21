// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The board pack: one printable page for leadership, from So What's routes and the board pack's own
// (app/api/pulse/board-pack), which reads every other figure for one scope with the same code as the
// pages, across Claude, ChatGPT and Codex. Admin: the organisation. Manager: every figure is their
// own department's. No person is named. "Print or save as PDF" uses the browser's print; the app's
// menus are hidden when printing.
'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { Notice, B } from '@/components/precision/ui';
import type { TargetRow } from '@/lib/pulse/targets-core';
import type { ReplyOutcomes } from '@/lib/pulse/reply-outcomes-summary';
import { mergeTime, type PrAssistSummary } from '@/lib/pulse/code/github-pr-assist';

interface PackCard { key: string; headline: string; body: string[]; refusal: string | null; buttons?: { go: string; hold: string }; decided: { chosen: 'go' | 'hold'; at: number } | null }
interface SoWhatBody { cards: PackCard[]; targets?: TargetRow[]; department: string | null }
interface Tried { measure: string | null; before: number | null; now: number | null; result: string | null; doneAt: number }
interface TeamPack { department: string; targets: TargetRow[]; tried: Tried[] }
type Split = { claude: ReplyOutcomes; openai: ReplyOutcomes };
interface Headline { targets: TargetRow[]; outcomes: ReplyOutcomes | null; byPlatform: Split | null }
interface Figures { scope: string | null; cowork: TeamPack[]; code: TeamPack[]; headline: { cowork: Headline; code: Headline }; prs: PrAssistSummary | null }
interface Pack {
  soWhat: { cowork: SoWhatBody | null; code: SoWhatBody | null };
  figures: Figures;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** A route's answer, or the reason it gave for not answering. */
async function get<T>(url: string): Promise<{ data: T } | { error: string }> {
  try {
    const r = await fetch(url);
    const body = await r.json().catch(() => null);
    return r.ok && body ? { data: body as T } : { error: typeof body?.error === 'string' && r.status === 403 ? body.error : '' };
  } catch {
    return { error: '' };
  }
}

function TargetLines({ rows }: { rows: TargetRow[] | undefined }) {
  if (!rows || rows.length === 0) return null;
  return (
    <ul className="m-0 mt-2 pl-5 text-[14px] leading-6">
      {rows.map(r => (
        <li key={r.key}>
          {r.label}: {r.value === null ? 'not enough data yet' : pct(r.value)}{r.split ? `, with ${r.split.map(s => `${s.name} ${s.value === null ? 'not enough data' : `at ${pct(s.value)}`}`).join(' and ')}` : ''} (target: {r.targetPct}% or {r.kind === 'floor' ? 'more' : 'less'}).{' '}
          <b>{r.status === 'on_track' ? 'On track.' : r.status === 'behind' ? 'Behind.' : 'Not measured.'}</b>
        </li>
      ))}
    </ul>
  );
}

function FirstTime({ o, split, names }: { o: ReplyOutcomes | null; split?: { claude: ReplyOutcomes; openai: ReplyOutcomes } | null; names: [string, string] }) {
  if (!o || o.answers < 20) return null;
  const reasons = o.reasons.filter(r => r.reason !== 'unclear').slice(0, 2).map(r => r.label.charAt(0).toLowerCase() + r.label.slice(1));
  return (
    <p className="m-0 mt-2 text-[14px] leading-6">
      <b>{pct(o.byOutcome.first_time / o.answers)}</b> of {o.answers.toLocaleString('en-GB')} answers worked first time{split && split.claude.answers >= 20 && split.openai.answers >= 20 ? ` (${names[0]} ${pct(split.claude.byOutcome.first_time / split.claude.answers)}, ${names[1]} ${pct(split.openai.byOutcome.first_time / split.openai.answers)})` : ''}.
      {o.missed > 0 && reasons.length > 0 && ` When an answer didn\u2019t work, the most common ${reasons.length === 1 ? 'reason was' : 'reasons were'}: ${reasons.join('; ')}.`}
    </p>
  );
}

function Recommendations({ body }: { body: SoWhatBody | null }) {
  if (!body) return <p className="m-0 mt-2 text-[14px] leading-6">These could not be loaded. Reload the page before printing.</p>;
  const cards = (body?.cards ?? []).filter(c => !c.refusal);
  if (cards.length === 0) return null;
  return (
    <ul className="m-0 mt-2 pl-5 flex flex-col gap-1.5 text-[14px] leading-6">
      {cards.map(c => (
        <li key={c.key}>
          <b>{c.headline}</b>
          {c.body[0] && <span className="block text-[13px] text-[#333333]">{c.body[0]}</span>}
          {c.decided && <span className="block text-[13px] text-[#666666]">Decided on {day(c.decided.at)}: {c.buttons?.[c.decided.chosen] ?? (c.decided.chosen === 'go' ? 'Yes' : 'Not now')}.</span>}
        </li>
      ))}
    </ul>
  );
}

function Teams({ teams }: { teams: TeamPack[] }) {
  const shown = teams.filter(t => t.targets.length > 0 || t.tried.length > 0);
  if (shown.length === 0) return null;
  return (
    <table className="w-full mt-2 border-collapse text-[13px]">
      <thead>
        <tr className="text-left text-[#666666]">
          <th className="font-medium py-1 pr-3">Team</th>
          <th className="font-medium py-1 pr-3">Targets</th>
          <th className="font-medium py-1">Coaching actions tried</th>
        </tr>
      </thead>
      <tbody>
        {shown.map(t => {
          const on = t.targets.filter(r => r.status === 'on_track').length;
          const measured = t.targets.filter(r => r.status !== 'not_measured').length;
          const checked = t.tried.filter(x => x.result && x.result !== 'too_few');
          const better = checked.filter(x => x.result === 'better').length;
          return (
            <tr key={t.department} className="border-t border-[#F2F2F2] align-top">
              <td className="py-1.5 pr-3">{t.department}</td>
              <td className="py-1.5 pr-3">{t.targets.length === 0 ? '—' : `${on} of ${measured} on track${measured < t.targets.length ? `, ${t.targets.length - measured} not measured` : ''}`}</td>
              <td className="py-1.5">
                {t.tried.length === 0 ? '—' : `${t.tried.length} tried. ${checked.length ? `The figure improved for ${better} of the ${checked.length} checked so far.` : 'None checked yet.'}`}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5 break-inside-avoid">
      <h3 className="m-0 text-[14px] font-semibold">{title}</h3>
      {children}
    </div>
  );
}

function BoardPack() {
  const [pack, setPack] = useState<Pack | { error: string } | null>(null);
  useEffect(() => {
    Promise.all([
      get<SoWhatBody>('/api/pulse/so-what'),
      get<SoWhatBody>('/api/pulse/code/so-what'),
      get<Figures>('/api/pulse/board-pack'),
    ]).then(([sw, swc, f]) => setPack('error' in f ? f : {
      soWhat: { cowork: 'data' in sw ? sw.data : null, code: 'data' in swc ? swc.data : null },
      figures: f.data,
    }));
  }, []);
  if (!pack) return <LoadingSpinner />;
  if ('error' in pack) {
    return <div className="p-6"><Notice tone="warn" title="Couldn't load the board pack">{pack.error && pack.error !== 'Forbidden' ? pack.error : pack.error ? 'The board pack is for admins and managers.' : 'Reload the page to try again.'}</Notice></div>;
  }
  const { scope, headline, cowork: coworkTeams, code: codeTeams, prs } = pack.figures;
  const prLead = prs && prs.merged > 0 ? prs : null;
  const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  return (
    <div className="board-pack mx-auto max-w-[820px] p-8 bg-white text-[#0A0A0A]">
      <style>{`@media print {
        aside, nav, header, [data-print-hide] { display: none !important; }
        body, html { background: #fff !important; }
        .board-pack { max-width: none; padding: 0; }
        @page { margin: 16mm; }
      }`}</style>
      <div data-print-hide className="flex items-center gap-3 mb-6">
        <Link href="/pulse/so-what" className={B.link}>Back to So What</Link>
        <button type="button" className={`${B.primary} ml-auto`} onClick={() => window.print()}>Print or save as PDF</button>
      </div>
      <p className="m-0 text-[12px] uppercase tracking-[0.08em] text-[#666666]">Board pack</p>
      <h1 className="m-0 mt-1 text-[26px] font-semibold tracking-[-0.01em]">How our people work with AI</h1>
      <p className="m-0 mt-1 text-[13px] text-[#666666]">{scope ? `${scope} · ` : 'The organisation · '}last 30 days · prepared {today}</p>

      <div className="mt-6">
        <h2 className="m-0 text-[14px] font-semibold uppercase tracking-[0.06em] text-[#666666]">Work Pulse</h2>
        {headline.cowork.targets.length > 0 && <Section title="How we compare with our targets"><TargetLines rows={headline.cowork.targets} /></Section>}
        {headline.cowork.outcomes && headline.cowork.outcomes.answers >= 20 && <Section title="Did the AI's answers work first time?"><FirstTime o={headline.cowork.outcomes} split={headline.cowork.byPlatform} names={['Claude Cowork', 'ChatGPT']} /></Section>}
        {(!pack.soWhat.cowork || pack.soWhat.cowork.cards.some(c => !c.refusal)) && <Section title="Recommendations"><Recommendations body={pack.soWhat.cowork} /></Section>}
        {coworkTeams.some(t => t.targets.length || t.tried.length) && <Section title="Teams"><Teams teams={coworkTeams} /></Section>}
      </div>

      <div className="mt-8">
        <h2 className="m-0 text-[14px] font-semibold uppercase tracking-[0.06em] text-[#666666]">Developer Pulse</h2>
        {headline.code.targets.length > 0 && <Section title="How we compare with our targets"><TargetLines rows={headline.code.targets} /></Section>}
        {headline.code.outcomes && headline.code.outcomes.answers >= 20 && <Section title="Did the AI's answers work first time?"><FirstTime o={headline.code.outcomes} split={headline.code.byPlatform} names={['Claude Code', 'Codex']} /></Section>}
        {prLead && (
          <Section title="Pull requests AI helped write">
            <p className="m-0 mt-2 text-[14px] leading-6">
              <b>{pct((prLead.claude.merged + prLead.codex.merged) / prLead.merged)}</b> of {prLead.merged.toLocaleString('en-GB')} merged pull requests in tracked repositories had AI help: {prLead.claude.merged.toLocaleString('en-GB')} with Claude Code{prLead.codex.merged > 0 ? `, ${prLead.codex.merged.toLocaleString('en-GB')} with Codex` : ''}.
              {' The true figure may be higher.'}
              {prLead.claude.medianHoursToMerge !== null && prLead.rest.medianHoursToMerge !== null && ` Typical time to merge: ${mergeTime(prLead.claude.medianHoursToMerge)} with Claude Code${prLead.codex.medianHoursToMerge !== null ? `, ${mergeTime(prLead.codex.medianHoursToMerge)} with Codex` : ''}, ${mergeTime(prLead.rest.medianHoursToMerge)} with no AI recorded.`}
            </p>
          </Section>
        )}
        {(!pack.soWhat.code || pack.soWhat.code.cards.some(c => !c.refusal)) && <Section title="Recommendations"><Recommendations body={pack.soWhat.code} /></Section>}
        {codeTeams.some(t => t.targets.length || t.tried.length) && <Section title="Teams"><Teams teams={codeTeams} /></Section>}
      </div>

      <p className="m-0 mt-8 pt-3 border-t border-[#EAEAEA] text-[11px] text-[#8F8F8F] leading-5">
        Claude judges how much work was handed over and whether answers worked first time. Pull requests and merge times are measured. An administrator sets the targets. Source: Frontier Command Centre.
      </p>
    </div>
  );
}

export default function BoardPackPage() {
  return <Suspense fallback={<LoadingSpinner />}><BoardPack /></Suspense>;
}
