// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Did the AI's answers work first time (lib/pulse/reply-outcomes-summary.ts), for one surface, following the
// page's All / Claude / OpenAI switch.
// Organisation figures on the overviews; on a person's page, their figures and the answers that
// didn't work, with the reason and what got in the way. AI-judged.

import { useEffect, useState } from 'react';
import { Panel, PanelFoot, Tag, BarRow, Muted, T } from '@/components/precision/ui';
import { REPLY_OUTCOMES } from '@/lib/pulse/reply-outcomes-prompt';
import type { PersonMiss, ReplyOutcomes } from '@/lib/pulse/reply-outcomes-summary';

const MIN_ANSWERS = 20;
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

interface Body { enabled: boolean; outcomes?: ReplyOutcomes | null; byPlatform?: { claude: ReplyOutcomes; openai: ReplyOutcomes } | null; misses?: PersonMiss[]; promptsShown?: boolean }

/** Which assistant the panel is about, in words. */
function assistant(surface: 'code' | 'cowork', vendor: 'all' | 'claude' | 'openai'): { title: string; products: string } {
  const claude = surface === 'code' ? 'Claude Code' : 'Claude Cowork';
  const openai = surface === 'code' ? 'Codex' : 'ChatGPT';
  if (vendor === 'claude') return { title: 'Did Claude\u2019s answers work first time?', products: claude };
  if (vendor === 'openai') return { title: `Did ${openai}\u2019s answers work first time?`, products: openai };
  return { title: 'Did the AI\u2019s answers work first time?', products: `${claude} and ${openai}` };
}

/** Why no answer has been judged: only a session still to be read gets better by waiting. */
export function noneYet(none: NonNullable<ReplyOutcomes['none']>, products: string, openai = 'ChatGPT'): string {
  if (none === 'no_replies') return `No replies are stored for ${products}, so there are no answers to judge.`;
  if (none === 'one_prompt') return 'No answers to judge: each is judged from what the person asks next, and nothing was asked after any of them.';
  if (none === 'switched_off') return `Judging is switched off for ${openai}.`;
  if (none === 'not_read') return 'None of the answers so far could be judged.';
  return 'No answers judged yet. A session is judged at least two hours after its last message.';
}

export default function ReplyOutcomesPanel({ surface, scope, userId, vendor = 'all' }: { surface: 'code' | 'cowork'; scope: 'org' | 'me'; userId?: string | null; vendor?: 'all' | 'claude' | 'openai' }) {
  // The answer is kept with the request it came from, so a switch never shows the last product's or person's figures.
  const [loaded, setLoaded] = useState<{ q: string; body: Body | null } | null>(null);
  const params = new URLSearchParams({ surface, scope, vendor });
  if (userId) params.set('userId', userId);
  const q = params.toString();

  useEffect(() => {
    let live = true;
    fetch(`/api/pulse/reply-outcomes?${q}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((b: Body) => { if (live) setLoaded({ q, body: b }); })
      .catch(() => { if (live) setLoaded({ q, body: null }); });
    return () => { live = false; };
  }, [q]);

  const body = loaded?.q === q ? loaded.body : null;
  const switching = loaded !== null && loaded.q !== q && loaded.body?.enabled;
  if (!switching && !body?.enabled) return null;
  const words = assistant(surface, vendor);
  const title = words.title;
  const subtitle = `${words.products} · last 30 days · judged from what the person asked next`;
  const tag = <Tag tone="judged">AI-judged</Tag>;
  if (!body) return <Panel title={title} subtitle={subtitle} right={tag}><Muted>Loading.</Muted></Panel>;
  const outcomes = body.outcomes;

  // The All view: each platform's own figure in grey under the total, as Work mix does.
  const claudeName = surface === 'code' ? 'Claude Code' : 'Claude Cowork';
  const openaiName = surface === 'code' ? 'Codex' : 'ChatGPT';
  const split = vendor === 'all' && body.byPlatform && body.byPlatform.openai.answers > 0 && body.byPlatform.claude.answers > 0 ? body.byPlatform : null;
  const withSplit = (main: string, claude: string, openai: string) => split
    ? <span className="flex flex-col items-end leading-tight"><span>{main}</span><span className="text-[12px] text-[#8F8F8F]">{`${claudeName} ${claude} · ${openaiName} ${openai}`}</span></span>
    : main;
  const reasonCount = (o: ReplyOutcomes, reason: string) => o.reasons.find(x => x.reason === reason)?.count ?? 0;

  const misses = body.misses ?? [];
  const missTable = scope === 'me' && misses.length > 0 ? (
        <div className="border-t border-[#F2F2F2]">
          <p className="m-0 px-3 pt-3 pb-1 text-[14px] text-[#0A0A0A]">Answers that didn’t work</p>
          <table className={T.table}>
            <thead>
              <tr className={T.headRow}>
                <th className={T.th}>Date</th>
                {split && <th className={T.th}>Tool</th>}
                {body.promptsShown && <th className={T.th}>What was asked</th>}
                <th className={T.th}>Why it didn’t work</th>
                <th className={T.th}>What went wrong</th>
              </tr>
            </thead>
            <tbody>
              {misses.map(m => (
                <tr key={m.id} className={T.row}>
                  <td className={`${T.td} whitespace-nowrap tabular-nums`}>{day(m.at)}{m.times > 1 ? ` · ${m.times} times` : ''}</td>
                  {split && <td className={`${T.td} whitespace-nowrap`}>{m.tool}</td>}
                  {body.promptsShown && <td className={T.td}>{m.prompt ?? '—'}</td>}
                  <td className={T.td}>{m.reasonLabel}{m.gaveUp ? ' (gave up)' : ''}</td>
                  <td className={T.td}>{m.note ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
  ) : null;

  if (!outcomes || outcomes.answers === 0) {
    return (
      <Panel title={title} subtitle={subtitle} right={tag}>
        <Muted>{noneYet(outcomes?.none ?? 'no_replies', words.products, openaiName)}</Muted>
      </Panel>
    );
  }
  if (outcomes.answers < MIN_ANSWERS) {
    return (
      <Panel title={title} subtitle={subtitle} right={tag}>
        <Muted>{`${outcomes.answers} answer${outcomes.answers === 1 ? '' : 's'} judged so far. Percentages show once there are ${MIN_ANSWERS}.`}</Muted>
        {missTable && <div className="-mx-3 -mb-3 mt-3">{missTable}</div>}
      </Panel>
    );
  }

  return (
    <Panel title={title} subtitle={subtitle} right={tag} flush>
      <div className="grid grid-cols-1 md:grid-cols-2">
        <div className="py-1 md:border-r md:border-[#F2F2F2]">
          <p className="m-0 px-3 pt-3 pb-1 text-[14px] text-[#0A0A0A]">
            <span className="text-[24px] font-semibold tabular-nums">{pct(outcomes.byOutcome.first_time, outcomes.answers)}%</span>{' '}
            of answers worked first time ({outcomes.byOutcome.first_time.toLocaleString()} of {outcomes.answers.toLocaleString()})
          </p>
          {split && (
            <div className="px-3 pb-1 text-[13px] text-[#666666] leading-5 tabular-nums">
              {([[claudeName, split.claude], [openaiName, split.openai]] as const).map(([name, o]) => (
                <div key={name}>{o.answers < MIN_ANSWERS ? `${name}: ${o.answers} answer${o.answers === 1 ? '' : 's'} judged so far` : `${name}: ${pct(o.byOutcome.first_time, o.answers)}% (${o.byOutcome.first_time.toLocaleString()} of ${o.answers.toLocaleString()})`}</div>
              ))}
            </div>
          )}
          {REPLY_OUTCOMES.map(o => {
            const n = outcomes.byOutcome[o.name];
            return <BarRow key={o.name} label={o.label} value={withSplit(`${pct(n, outcomes.answers)}% (${n.toLocaleString()})`, split ? split.claude.byOutcome[o.name].toLocaleString() : '', split ? split.openai.byOutcome[o.name].toLocaleString() : '')} pct={pct(n, outcomes.answers)} tone="judged" />;
          })}
        </div>
        <div className="py-1">
          <p className="m-0 px-3 pt-3 pb-1 text-[14px] text-[#0A0A0A]">
            Why {outcomes.missed.toLocaleString()} {outcomes.missed === 1 ? 'answer' : 'answers'} needed correcting or {outcomes.missed === 1 ? 'was' : 'were'} given up on
          </p>
          {outcomes.reasons.length === 0
            ? <div className="px-3 py-2"><Muted>None did.</Muted></div>
            : outcomes.reasons.map(r => (
              <BarRow key={r.reason} label={r.label} value={withSplit(`${pct(r.count, outcomes.missed)}% (${r.count.toLocaleString()})`, split ? reasonCount(split.claude, r.reason).toLocaleString() : '', split ? reasonCount(split.openai, r.reason).toLocaleString() : '')} pct={pct(r.count, outcomes.missed)} tone="judged" />
            ))}
        </div>
      </div>
      {missTable}
      <PanelFoot>
        Claude judges each answer from what the person asked next.
        {outcomes.notJudged ? ` ${outcomes.notJudged.toLocaleString()} answer${outcomes.notJudged === 1 ? '' : 's'} could not be judged, mostly because nothing was asked after ${outcomes.notJudged === 1 ? 'it' : 'them'}.` : ''}
      </PanelFoot>
    </Panel>
  );
}
