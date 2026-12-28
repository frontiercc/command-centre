// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The Dashboard summary's sentence on which tier most of the week's prompts were in. Written here
 * from the figures, never by the model: the number check catches a wrong number but not a wrong
 * word, so a model could call a smaller tier the largest and nothing would stop it. Pure.
 */
import { wholeShares } from '@/lib/pulse/briefings/format';
import { tierList, type TierNames } from '@/lib/pulse/tier-names';

export interface TierMix { tier1: number; tier2: number; tier3: number }

/** The largest share in words, or null when nothing was judged. */
function largestShare(names: TierNames, mix: TierMix): { words: string; level: boolean; howMuch: string } | null {
  const counts = [mix.tier1, mix.tier2, mix.tier3];
  const shares = wholeShares(counts);
  if (!shares) return null;
  const max = Math.max(...counts);
  const top = tierList(names).filter((_, i) => counts[i] === max);
  const list = top.length < 3 ? top.join(' and ') : `${top[0]}, ${top[1]} and ${top[2]}`;
  const share = shares[counts.indexOf(max)];
  return {
    words: /\bwork$/i.test(list) ? list : `${list} work`,
    level: top.length > 1,
    howMuch: max === counts[0] + counts[1] + counts[2] ? 'all' : share === 100 ? 'nearly all' : `${share}%`,
  };
}

/** `openai` is null when ChatGPT is not connected or not shown. */
export function tierSentence(names: TierNames, claude: TierMix, openai: TierMix | null): string | null {
  const c = largestShare(names, claude);
  const o = openai ? largestShare(names, openai) : null;
  const say = (m: NonNullable<typeof c>, sentTo: string) => m.level
    ? `Claude judged this week's prompts${sentTo} to be split evenly between ${m.words}.`
    : `Claude judged ${m.howMuch} of this week's prompts${sentTo} to be ${m.words}${m.howMuch.endsWith('%') ? ', the largest share' : ''}.`;
  // One product's figures are named once a second product is connected.
  const parts = [c && say(c, openai ? ' sent to Claude' : ''), o && say(o, ' sent to ChatGPT')].filter(Boolean);
  return parts.length > 0 ? parts.join(' ') : null;
}
