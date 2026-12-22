// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// One suggested route, in words.
import Link from 'next/link';
import { prettyModel } from '@/components/finance/ModelEfficiencySection';
import { money, pct } from '@/components/spend-review/shared';
import type { Surface, Route } from '@/components/finance/spend-review/types';
import { useTierNames } from '@/components/finance/spend-review/names';

/** "half", "a quarter", "a third", else "40%". */
function priceShare(ratio: number): string {
  if (Math.abs(ratio - 0.5) < 0.03) return 'half';
  if (Math.abs(ratio - 0.25) < 0.02) return 'a quarter';
  if (Math.abs(ratio - 1 / 3) < 0.02) return 'a third';
  if (Math.abs(ratio - 0.2) < 0.02) return 'a fifth';
  return pct(ratio);
}

/** The kind of route, as the mono tag at the start of each route row. */
export function routeKind(r: Route): string {
  if (r.kind === 'context') return 'Context';
  if (r.kind === 'tool') return r.toolType === 'skill' ? 'Skill' : 'Connector';
  return r.direction === 'trial' ? 'Trial' : 'Model';
}

export function RouteText({ r, name, surface }: { r: Route; name: string; surface: Surface }) {
  const top = useTierNames(surface).t3.toLowerCase();
  if (r.kind === 'context') {
    const reader = surface === 'chatgpt' ? 'ChatGPT' : surface === 'codex' ? 'Codex' : 'Claude';
    return (
      <span>
        <span className="font-semibold">Long conversations.</span> {pct(r.rereadShare)} of this cost is {reader} re-reading earlier conversation on every message, against {pct(r.peerRereadShare)} for colleagues doing the same work.
        {' '}Starting a fresh session for each new piece of work cuts that whatever the model, though a fresh session loses the earlier context.
      </span>
    );
  }
  if (r.kind === 'tool') {
    const thing = r.toolType === 'skill' ? 'skill' : 'connector';
    return (
      <span>
        <span className="font-semibold">{r.peerUsers} colleagues</span> use the{' '}
        {r.libraryEntryId
          ? <Link href={`/library/${r.libraryEntryId}`} className="font-medium text-[#1F6F8B] hover:underline">{r.name}</Link>
          : <span className="font-medium">{r.name}</span>}{' '}
        {thing} for this work, in {pct(r.peerSessionShare)} of their sessions. {name} hasn&apos;t used it in the last 90 days.
      </span>
    );
  }
  const outcome = r.metric === 'produced' ? 'produce a file' : `reach ${top} work`;
  const fromWho = r.from.basis === 'colleagues' ? `on ${prettyModel(r.fromModel)}` : `on ${prettyModel(r.fromModel)} (${name}'s own sessions)`;
  const saving = r.estSavingUsd !== null && (
    <span className="text-[#1F6F8B]"> About {money(r.estSavingUsd)} less this month at list price{r.savingShare !== null ? `, roughly ${pct(r.savingShare)} of this work's cost` : ''} (estimate).</span>
  );
  if (r.direction === 'save') {
    return (
      <span>
        <span className="font-semibold">Save with {prettyModel(r.toModel)}.</span> It costs {priceShare(r.priceRatio)} as much per token as {prettyModel(r.fromModel)}
        {r.metric && r.from.rate !== null && r.to.rate !== null
          ? <>, and colleagues&apos; sessions of this work on it {outcome} {r.to.rate >= r.from.rate ? 'more often' : 'nearly as often'} ({pct(r.to.rate)} against {pct(r.from.rate)} {fromWho}, over {r.to.sessions} sessions).</>
          : <>. {r.to.people} colleagues use it for this work ({r.to.sessions} sessions); Command Centre can&apos;t compare their results yet.</>}
        {saving}
      </span>
    );
  }
  if (r.direction === 'trial') {
    return (
      <span>
        <span className="font-semibold">Worth a trial: {prettyModel(r.toModel)}.</span> A bigger saving: it costs {priceShare(r.priceRatio)} as much per token as {prettyModel(r.fromModel)}.
        {' '}Too few colleagues use it for this work to show how it does (untested here), so try it on a few sessions first.
        {saving}
      </span>
    );
  }
  return (
    <span>
      <span className="font-semibold">Worth trying {prettyModel(r.toModel)}.</span> Colleagues&apos; sessions of this work on it {outcome} {pct(r.to.rate)} of the time,
      against {pct(r.from.rate)} {fromWho}, over {r.to.sessions} sessions. It costs {r.priceRatio.toFixed(1)} times as much per token.
    </span>
  );
}
