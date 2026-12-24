// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

/**
 * How the coding work is run, for the four Developer Pulse pages: which subagents are used, and who
 * works from a written spec. The same two panels for the organisation, a department and a person
 * (GET /api/pulse/code/ways). Measured, so no figure here is Claude's judgement.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Frame, Track } from '@/components/pulse/WorkPulseOverview';
import type { Who } from '@/components/pulse/MyPulsePanels';
import { SPEC_STEP_LABELS, type SpecStep } from '@/lib/pulse/code/spec-steps';
import type { SpecUse, SubagentUse, WaysOfWorking } from '@/lib/pulse/code/ways';

export type WaysSubject = { kind: 'org' } | { kind: 'dept'; name: string } | { kind: 'person'; who: Who; userId?: string | null };

const PERIOD = 'Last 30 days';
const n = (v: number) => v.toLocaleString('en-GB');
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;
const usd = (v: number) => (v >= 100 ? `$${Math.round(v).toLocaleString('en-GB')}` : v > 0 && v < 0.005 ? '<$0.01' : `$${v.toFixed(2)}`);
const share = (v: number) => (v > 0 && v < 0.01 ? 'under 1%' : `${Math.round(v * 100)}%`);
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const SOURCE: Record<string, string> = { built_in: 'Built in', plugin: 'Plugin', own: 'Custom', withheld: 'Custom' };

export default function WaysPanels({ subject, vendor }: { subject: WaysSubject; vendor: 'all' | 'claude' | 'openai' }) {
  const params = new URLSearchParams({ vendor });
  if (subject.kind === 'org') params.set('scope', 'org');
  else if (subject.kind === 'dept') params.set('dept', subject.name);
  else if (subject.userId) params.set('userId', subject.userId);
  const q = params.toString();
  // Kept with the request it answers, so a switch never shows the last person's or product's figures.
  const [loaded, setLoaded] = useState<{ q: string; ways: WaysOfWorking | null } | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/pulse/code/ways?${q}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((ways: WaysOfWorking) => { if (live) setLoaded({ q, ways }); })
      .catch(() => { if (live) setLoaded({ q, ways: null }); });
    return () => { live = false; };
  }, [q]);

  const ready = loaded?.q === q;
  const failed = "Couldn't load this. Try refreshing the page.";
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
      {ready && loaded.ways
        ? <Subagents use={loaded.ways.subagents} subject={subject} />
        : <Frame title={subagentTitle(subject)} period={PERIOD} answer={ready ? failed : 'Loading.'} />}
      {ready && loaded.ways
        ? <Specs use={loaded.ways.specs} subject={subject} vendor={vendor} />
        : <Frame title={specTitle(subject)} period={PERIOD} answer={ready ? failed : 'Loading.'} />}
    </div>
  );
}

const subagentTitle = (s: WaysSubject) => (s.kind === 'org' ? 'Which subagents are people using?'
  : s.kind === 'dept' ? `Which subagents does ${s.name} use?` : s.who.you ? 'Which subagents do you use?' : `Which subagents does ${s.who.name} use?`);
const specTitle = (s: WaysSubject) => (s.kind === 'org' ? 'Who starts with a spec?'
  : s.kind === 'dept' ? `Does ${s.name} start with a spec?` : s.who.you ? 'Do you start with a spec?' : `Does ${s.who.name} start with a spec?`);

function Row({ label, value, bar }: { label: ReactNode; value: ReactNode; bar: number }) {
  return (
    <div className="grid grid-cols-[minmax(0,190px)_minmax(0,1fr)_128px] gap-2.5 items-center py-[3px] text-[13px]">
      <span className="text-[#333333] leading-4 min-w-0 truncate">{label}</span>
      <Track value={bar} />
      <span className="text-right tabular-nums text-[#333333] whitespace-nowrap">{value}</span>
    </div>
  );
}

function Subagents({ use, subject }: { use: SubagentUse | null; subject: WaysSubject }) {
  const title = subagentTitle(subject);
  if (!use) return <Frame title={title} period={PERIOD} answer="Codex doesn't send this." />;
  const person = subject.kind === 'person';
  const who = person ? (subject.who.you ? 'You' : subject.who.name) : null;
  if (use.rows.length === 0) {
    const none = person ? <>{who} {subject.who.you ? "haven't" : "hasn't"} used a subagent in the last 30 days.</> : <>No one has used a subagent in the last 30 days.</>;
    return <Frame title={title} period={PERIOD} answer={none} />;
  }
  const cost = use.spendUsd === null ? null
    : <> {!person ? 'Subagents cost' : use.total === 1 ? 'It cost' : 'They cost'} <b>{usd(use.spendUsd)}</b>{use.shareOfSpend !== null && <>, {share(use.shareOfSpend)} of {person ? (subject.who.you ? 'your' : 'their') : 'the'} Claude Code spend</>}.</>;
  const bySpend = use.rows.some(r => (r.spendUsd ?? 0) > 0);
  const max = Math.max(...use.rows.map(r => (bySpend ? r.spendUsd ?? 0 : r.sessions)), bySpend ? 0.0001 : 1);
  return (
    <Frame
      title={title}
      period={PERIOD}
      answer={<>{person
        ? <>{who} used <b>{plural(use.total, 'subagent', 'subagents')}</b>.</>
        : <><b>{n(use.peopleUsing)}</b> of {plural(use.people, 'person', 'people')} on Claude Code used {use.total === 1 ? 'a subagent' : 'subagents'}.</>}{cost}</>}
      note={use.total > use.rows.length ? `The ${use.rows.length} ${bySpend ? 'that cost most' : 'used most'}, of ${n(use.total)}.` : undefined}
    >
      {use.rows.map(r => (
        <Row
          key={r.name}
          label={<span title={r.name}>{r.source === 'withheld' ? 'Name not sent' : r.name.replace(':', ' · ')} <span className="text-[12px] text-[#8F8F8F]">{SOURCE[r.source]}</span></span>}
          bar={(bySpend ? r.spendUsd ?? 0 : r.sessions) / max}
          value={<>{person ? plural(r.sessions, 'session', 'sessions') : plural(r.people, 'person', 'people')}{r.spendUsd !== null && ` · ${usd(r.spendUsd)}`}</>}
        />
      ))}
    </Frame>
  );
}

const STEP_ORDER: SpecStep[] = ['spec', 'plan', 'tasks', 'build'];

function Specs({ use, subject, vendor }: { use: SpecUse; subject: WaysSubject; vendor: 'all' | 'claude' | 'openai' }) {
  const title = specTitle(subject);
  const person = subject.kind === 'person';
  const who = person ? (subject.who.you ? 'You' : subject.who.name) : null;
  if (use.features === 0) {
    const none = person ? <>{who} {subject.who.you ? "haven't" : "hasn't"} worked from a written spec in the last 30 days.</> : <>No one has worked from a written spec in the last 30 days.</>;
    return <Frame title={title} period={PERIOD} answer={none} />;
  }
  const built = use.steps.find(s => s.step === 'build')?.features ?? 0;
  const on = vendor === 'openai' ? 'Codex' : vendor === 'claude' ? 'Claude Code' : 'coding tools';
  const got = built === 0 ? (use.features === 1 ? <>It hasn&rsquo;t reached building yet.</> : <>None have reached building yet.</>)
    : built === use.features ? (use.features === 1 ? <>It has reached building.</> : <>All of them have reached building.</>)
    : <><b>{n(built)}</b> {built === 1 ? 'has' : 'have'} reached building.</>;
  return (
    <Frame
      title={title}
      period={PERIOD}
      answer={<>{person
        ? <>{who} worked on <b>{plural(use.features, 'feature', 'features')}</b> from a written spec.</>
        : <><b>{n(use.peopleUsing)}</b> of {plural(use.people, 'person', 'people')} on {on} worked from a written spec, on <b>{plural(use.features, 'feature', 'features')}</b>.</>} {got}</>}
      note="A feature counts at every step up to the furthest one it reached."
    >
      {STEP_ORDER.map(step => {
        const f = use.steps.find(s => s.step === step)?.features ?? 0;
        return <Row key={step} label={SPEC_STEP_LABELS[step]} bar={f / use.features} value={plural(f, 'feature', 'features')} />;
      })}
      <p className="m-0 mt-2.5 text-[13px] leading-5 text-[#333333]">
        <span className="font-semibold">Approach:</span> {use.approaches.map(a => `${a.label} ${n(a.features)}`).join(' · ')}
      </p>
      {use.departments.length > 0 && (
        <div className="mt-2.5 pt-2.5 border-t border-dashed border-[#EAEAEA]">
          <p className="m-0 mb-1 text-[13px] font-semibold text-[#333333]">By department</p>
          {use.departments.map(d => <Row key={d.department} label={d.department} bar={d.peopleUsing / d.people} value={`${n(d.peopleUsing)} of ${plural(d.people, 'person', 'people')}`} />)}
        </div>
      )}
      {use.list.length > 0 && (
        <div className="mt-2.5 pt-2.5 border-t border-dashed border-[#EAEAEA]">
          <p className="m-0 mb-1 text-[13px] font-semibold text-[#333333]">Features{use.features > use.list.length ? `, the ${use.list.length} most recent` : ''}</p>
          {use.list.map((f, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto_52px] gap-3 items-baseline py-[3px] text-[13px]">
              <span className="min-w-0 truncate text-[#333333]" title={f.feature ?? undefined}>{f.feature ?? 'Name not sent'} <span className="text-[12px] text-[#8F8F8F]">{f.label}</span></span>
              <span className="text-[#666666] whitespace-nowrap">{SPEC_STEP_LABELS[f.reached]}</span>
              <span className="text-right text-[#8F8F8F] tabular-nums whitespace-nowrap">{day(f.lastAt)}</span>
            </div>
          ))}
        </div>
      )}
    </Frame>
  );
}
