// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * This calendar month's spend for one person or a set of people, by product, against last month
 * at the same point. Spend stays on the calendar month everywhere, because Anthropic's limits and
 * FinOps run by month. Read from the same chargeback figures FinOps uses, never a second sum.
 */
import { buildChargeback, type ChargebackReport } from '@/lib/finance/chargeback';
import { currentPeriod } from '@/lib/finance/period';
import { monthToCompare } from '@/lib/finance/months';
import { showsOnePerson } from '@/lib/pulse/team-spend';
import { openaiShown } from '@/lib/sources/openai-visibility';

export interface MonthSpend {
  products: Array<{ label: string; usd: number }>;
  totalUsd: number;
  /** Last month's total, or null when there was none to compare with. */
  lastMonthUsd: number | null;
  /** How far through this month we are, so a part-month can be compared fairly. */
  elapsed: number;
  estimated: boolean;
}

export async function monthSpend(
  userIds: string[],
  vendor: 'all' | 'claude' | 'openai',
  nowS: number,
  /** For a team, shown to people who may not see one person's spend: returns 'hidden' where one or two people spent it. */
  opts: { holdBackSmall?: boolean } = {},
): Promise<MonthSpend | 'hidden' | null> {
  if (userIds.length === 0) return null;
  const ids = new Set(userIds);
  const period = currentPeriod(nowS);
  // Only these people's rows are read; the whole organisation's spend is not needed here.
  const only = { userIds: [...ids] };
  const previous = await monthToCompare(period, nowS);
  const [cur, last] = await Promise.all([buildChargeback(period, nowS, {}, only), previous ? buildChargeback(previous, nowS, {}, only) : null]);
  const sum = (r: ChargebackReport | null) => {
    const t = { cowork: 0, code: 0, chatgpt: 0, codex: 0 };
    const by = { cowork: new Set<string>(), code: new Set<string>(), chatgpt: new Set<string>(), codex: new Set<string>() };
    if (!r) return { t, by };
    for (const u of [...r.costCentres.flatMap(c => c.users), ...r.unallocated.users]) {
      if (!ids.has(u.userId)) continue;
      for (const [k, usd] of [['cowork', u.coworkUsd], ['code', u.codeUsd], ['chatgpt', u.chatgptUsd ?? 0], ['codex', u.codexUsd ?? 0]] as const) {
        t[k] += usd;
        if (usd > 0) by[k].add(u.userId);
      }
    }
    return { t, by };
  };
  const { t: a, by: spentBy } = sum(cur), { t: b, by: spentBefore } = sum(last);
  const pick = (t: typeof a) => [
    ...(vendor !== 'openai' ? [{ label: 'Claude Cowork', usd: t.cowork }, { label: 'Claude Code', usd: t.code }] : []),
    ...(vendor !== 'claude' ? [{ label: 'ChatGPT', usd: t.chatgpt }, { label: 'Codex', usd: t.codex }] : []),
  ];
  const lastTotal = pick(b).reduce((s, p) => s + p.usd, 0);
  // How many people a total came from. One tab's total taken from another's gives the third, so a
  // tab is held back when either product's total is one or two people's.
  // With ChatGPT and Codex hidden on the Hub there is only Claude's.
  const openaiSeen = await openaiShown();
  const small = (t: typeof a, by: typeof spentBy) => {
    const claude = new Set([...by.cowork, ...by.code]), openai = new Set([...by.chatgpt, ...by.codex]);
    const claudeUsd = t.cowork + t.code, openaiUsd = openaiSeen ? t.chatgpt + t.codex : 0;
    if (vendor === 'all') return showsOnePerson(new Set([...claude, ...openai]).size, claudeUsd + openaiUsd);
    return showsOnePerson(claude.size, claudeUsd) || showsOnePerson(openai.size, openaiUsd);
  };
  const holdBack = opts.holdBackSmall === true;
  if (holdBack && small(a, spentBy)) return 'hidden';
  const noSplit = holdBack && (Object.keys(spentBy) as Array<keyof typeof spentBy>).some(k => showsOnePerson(spentBy[k].size, a[k]));
  return {
    products: noSplit ? [] : pick(a).filter(p => p.usd > 0),
    totalUsd: pick(a).reduce((s, p) => s + p.usd, 0),
    lastMonthUsd: lastTotal > 0 && !(holdBack && small(b, spentBefore)) ? lastTotal : null,
    elapsed: Math.min(1, Math.max(0.01, (nowS - cur.periodStart) / (cur.periodEnd - cur.periodStart))),
    estimated: cur.estimated,
  };
}
