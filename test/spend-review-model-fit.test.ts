// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Spend Review model advice (pure). The rules, after a production deployment's real data
//: a suggested model needs MIN_ADVICE_SESSIONS colleague sessions
// (Fable 5.1's 5 sessions must never beat Opus 5.5's 53); cheaper or dearer is
// judged on per-token list price, not cost per session (Sonnet 5, at half Opus
// 5.5's price, looked dearer per session because its sessions were bigger);
// and with no evidence either way, a much cheaper model is offered as a
// clearly labelled trial. Plus the built-in tool list and index helpers.
import { describe, it, expect } from 'vitest';
import {
  deriveModelFit, newTally, tallySession, halfSpendCount, priorPeriod,
  SAVE_MAX_OUTCOME_DROP, STEP_UP_MIN_OUTCOME_GAIN, MIN_SAVE_USD, MIN_ADVICE_SESSIONS, savingWorthIt,
  contextAdvice, REREAD_SHARE_MIN, REREAD_ABOVE_PEERS, efficiencyRatio, keepsDepth,
} from '@/lib/finance/spend-review';
import { mainModel, bySpend, spendsWithout } from '@/lib/finance/spend-review/tally';
import { withPersonSpend } from '@/lib/finance/spend-review/model-advice';
import { deriveFlag } from '@/lib/finance/model-efficiency/flag';
import { summariseScheduledTask } from '@/lib/finance/spend-review/scheduled-tasks';
import { toolKey } from '@/lib/finance/spend-review/peers';
import { routesFor } from '@/lib/finance/spend-review/routes';
import { MAX_TOOL_ROUTES } from '@/lib/finance/spend-review/limits';
import { isBuiltInTool } from '@/lib/finance/spend-review-builtins';
import { DEFAULT_RATES } from '@/lib/pulse/code/rates';

type Session = { spend: number; produced: boolean | null; tier: number | null };

/** A tally of `n` sessions spread over `people` people. */
function tally(n: number, people: number, s: (i: number) => Session) {
  const t = newTally();
  for (let i = 0; i < n; i++) tallySession(t, { userId: `u${i % people}`, ...s(i) });
  return t;
}

/** A month of the person's usage on one model: 10M input + 1M output tokens. */
const USAGE = (m: string) => new Map([[m, { inputTokens: 10_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheCreationTokens: 0 }]]);
const N = MIN_ADVICE_SESSIONS;

const OPUS = 'claude-opus-4-6';      // $5 / $25
const SONNET = 'claude-sonnet-4-6';  // $3 / $15 — 60% of Opus
const HAIKU = 'claude-haiku-4-5';    // $1 / $5 — 20% of Opus
const FABLE = 'claude-fable-5-1';    // $10 / $50 — twice Opus

/** Rates with only the models a test names, so the trial candidate is predictable. */
function rates(...models: string[]) {
  return Object.fromEntries(models.map(m => [m, DEFAULT_RATES[m] ?? { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 }]));
}

describe('ties', () => {
  it('names the same main model whichever was read first', () => {
    expect(mainModel(new Map([[SONNET, 2], [OPUS, 2]]))).toBe(OPUS);
    expect(mainModel(new Map([[OPUS, 2], [SONNET, 2]]))).toBe(OPUS);
  });

  it('treats sums that differ only by rounding as a tie', () => {
    expect(bySpend(0.1 + 0.2 + 0.3, 0.3 + 0.2 + 0.1)).toBe(0);
    expect(bySpend(2, 1)).toBeLessThan(0);
    expect(bySpend(1, 1.01)).toBeGreaterThan(0);
  });

  it('suggests the same model out of two at one price, whichever was read first', () => {
    const OLDER = 'claude-sonnet-4-5';
    const OLDER_OPUS = 'claude-opus-4-5';
    const fit = (mine: string, order: string[], sessions: Record<string, number>, deep: boolean) => deriveModelFit('cowork',
      new Map([[mine, tally(6, 1, () => ({ spend: 5, produced: null, tier: 2 }))]]),
      new Map(order.map(m => [m, tally(sessions[m] ?? N, 4, () => ({ spend: 1, produced: null, tier: deep ? 3 : 2 }))])),
      USAGE(mine), rates(mine, ...order)).advice;
    for (const order of [[SONNET, OLDER], [OLDER, SONNET]]) {
      expect(fit(OPUS, order, {}, false)).toMatchObject({ direction: 'save', toModel: OLDER });
      // More colleague sessions behind it wins.
      expect(fit(OPUS, order, { [SONNET]: N * 2 }, false)).toMatchObject({ direction: 'save', toModel: SONNET });
    }
    for (const order of [[OPUS, OLDER_OPUS], [OLDER_OPUS, OPUS]]) {
      expect(fit(SONNET, order, {}, true)).toMatchObject({ direction: 'step_up', toModel: OLDER_OPUS });
    }
  });

  it('lists models only colleagues used dearest first, then by name, after the ones the person spent on', () => {
    const colleagues = (order: string[]) => new Map(order.map(m => [m, tally(N, 4, () => ({ spend: 1, produced: null, tier: 2 }))]));
    const you = new Map([[HAIKU, tally(6, 1, () => ({ spend: 5, produced: null, tier: 2 }))]]);
    const all = [FABLE, 'claude-sonnet-4-5', SONNET, OPUS];
    for (const order of [all, [...all].reverse()]) {
      const { rows } = deriveModelFit('cowork', you, colleagues(order), USAGE(HAIKU), rates(HAIKU, ...all));
      expect(withPersonSpend(rows, new Map([[HAIKU, 30]]), 30).map(r => r.model)).toEqual([HAIKU, FABLE, OPUS, 'claude-sonnet-4-5', SONNET]);
    }
  });

  it('names the same costly model for a scheduled task that spent equally on two', () => {
    const run = (order: string[]) => summariseScheduledTask('digest', 'cowork', [1, 2].map(startedAt => ({ startedAt, spendByModel: new Map(order.map(m => [m, 3])) })), DEFAULT_RATES);
    expect(run([OPUS, 'claude-opus-4-5'])).toEqual(run(['claude-opus-4-5', OPUS]));
  });

  it('offers the same skills and connectors whichever was read first', () => {
    const keys = [['skill', 'delta'], ['connector', 'delta'], ['skill', 'alpha'], ['skill', 'beta'], ['skill', 'gamma']].map(([t, n]) => toolKey(t as 'skill' | 'connector', n));
    const offered = (order: string[]) => routesFor(
      { share: 1, spendUsd: 10, surface: 'cowork', byModel: new Map(), usageByModel: new Map(), products: new Map() },
      { users: { size: 4 }, sessionCount: 10, sessionSpends: spendsWithout([], []), spendByModel: new Map(), byModel: new Map(), usageByModel: new Map(),
        toolUsers: new Map(order.map(k => [k, { size: 4 }])), toolSessions: new Map(order.map(k => [k, 5])) },
      { skills: new Set(), connectors: new Set() }, new Map(), null, {},
    ).routes.map(r => r.kind === 'tool' && `${r.toolType} ${r.name}`);
    expect(offered(keys)).toHaveLength(MAX_TOOL_ROUTES);
    expect(offered([...keys].reverse())).toEqual(offered(keys));
  });
});

describe('deriveModelFit', () => {
  it('gives the same advice whichever model was read first, when sessions tie: the one that cost more', () => {
    const opus = [OPUS, tally(3, 1, () => ({ spend: 5, produced: null, tier: 2 }))] as const;
    const sonnet = [SONNET, tally(3, 1, () => ({ spend: 2, produced: null, tier: 2 }))] as const;
    for (const you of [new Map([opus, sonnet]), new Map([sonnet, opus])]) {
      expect(deriveModelFit('cowork', you, new Map(), USAGE(OPUS), rates(OPUS, SONNET, HAIKU)).trial).toMatchObject({ fromModel: OPUS, toModel: HAIKU });
    }
  });

  it('saves with a model that is clearly cheaper per token and does as well', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: true, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 4, i => ({ spend: 5, produced: i < N * 0.6, tier: 2 }))],
      [SONNET, tally(N, 4, i => ({ spend: 1, produced: i < N * 0.6, tier: 2 }))],
    ]);
    const { rows, advice } = deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET));
    expect(rows.map(r => r.model)).toEqual([OPUS, SONNET]); // dearest first
    expect(advice).toMatchObject({ direction: 'save', fromModel: OPUS, toModel: SONNET, metric: 'produced', from: { basis: 'colleagues', rate: 0.6 }, to: { people: 4, rate: 0.6, sessions: N } });
    expect(advice!.priceRatio).toBeCloseTo(0.6, 6);
    expect(advice!.estSavingUsd).toBeGreaterThanOrEqual(MIN_SAVE_USD);
  });

  it("saves on price even when colleagues' sessions on the cheaper model are bigger (the Sonnet 5 case)", () => {
    const you = new Map([[OPUS, tally(3, 1, () => ({ spend: 3, produced: false, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 5, i => ({ spend: 0.6, produced: i < N * 0.2, tier: 2 }))],   // $0.60 a session, 20%
      [SONNET, tally(N, 5, i => ({ spend: 0.7, produced: i < N * 0.3, tier: 2 }))], // $0.70 a session, 30%
    ]);
    expect(deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET)).advice).toMatchObject({ direction: 'save', toModel: SONNET });
  });

  it('never suggests a model on a handful of sessions, however good they look (the Fable 5.1 case)', () => {
    const you = new Map([[OPUS, tally(3, 1, () => ({ spend: 3, produced: false, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(53, 19, i => ({ spend: 0.6, produced: i < 11, tier: 2 }))], // 21%
      [FABLE, tally(5, 3, i => ({ spend: 4, produced: i < 2, tier: 2 }))],     // 40%, 5 sessions
    ]);
    const { advice } = deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, FABLE));
    expect(advice?.toModel).not.toBe(FABLE);
  });

  it('does not save with a cheaper model whose results are clearly worse', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: true, tier: 2 }))]]);
    const worse = Math.round(N * (0.6 - SAVE_MAX_OUTCOME_DROP - 0.1));
    const colleagues = new Map([
      [OPUS, tally(N, 4, i => ({ spend: 5, produced: i < N * 0.6, tier: 2 }))],
      [SONNET, tally(N, 4, i => ({ spend: 1, produced: i < worse, tier: 2 }))],
    ]);
    expect(deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET)).advice).toBeNull();
  });

  it('steps up to a clearly bigger model that colleagues get clearly more from', () => {
    const you = new Map([[HAIKU, tally(8, 1, () => ({ spend: 0.2, produced: null, tier: 1 }))]]);
    const colleagues = new Map([
      [HAIKU, tally(N, 3, i => ({ spend: 0.2, produced: null, tier: i < N * 0.1 ? 3 : 1 }))],  // 10% deep
      [SONNET, tally(N, 3, i => ({ spend: 0.8, produced: null, tier: i < N * 0.4 ? 3 : 2 }))], // 40% deep
    ]);
    const { advice } = deriveModelFit('code', you, colleagues, USAGE(HAIKU), rates(HAIKU, SONNET));
    expect(advice).toMatchObject({ direction: 'step_up', fromModel: HAIKU, toModel: SONNET, metric: 'deep', to: { sessions: N } });
    expect(advice!.to.rate! - advice!.from.rate!).toBeGreaterThanOrEqual(STEP_UP_MIN_OUTCOME_GAIN);
  });

  it('never steps up to a model of about the same price, even with better outcomes', () => {
    // Opus 4.6 and Opus 4.8 cost the same per token: a sibling, not a bigger model.
    const you = new Map([[OPUS, tally(8, 1, () => ({ spend: 2, produced: null, tier: 1 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 3, () => ({ spend: 2, produced: null, tier: 1 }))],
      ['claude-opus-4-8', tally(N, 3, () => ({ spend: 2, produced: null, tier: 3 }))],
    ]);
    expect(deriveModelFit('code', you, colleagues, USAGE(OPUS), rates(OPUS, 'claude-opus-4-8')).advice).toBeNull();
  });

  it('offers a much cheaper model as a labelled trial when colleagues give no evidence either way', () => {
    const you = new Map([[OPUS, tally(4, 1, () => ({ spend: 3, produced: false, tier: 2 }))]]);
    const { advice, trial } = deriveModelFit('cowork', you, new Map(), USAGE(OPUS), rates(OPUS, SONNET, HAIKU, '<synthetic>'));
    expect(advice).toBeNull();
    expect(trial).toMatchObject({ direction: 'trial', fromModel: OPUS, toModel: HAIKU, metric: null });
    expect(trial!.priceRatio).toBeCloseTo(0.2, 6);
    expect(trial!.estSavingUsd).toBeGreaterThanOrEqual(MIN_SAVE_USD);
  });

  it('prefers a proven cheaper model to an untested trial early in the month (the Marco case)', () => {
    // Under $5 saved so far this month, but over a quarter of the work's spend: still worth saying.
    const you = new Map([[OPUS, tally(3, 1, () => ({ spend: 2.9, produced: false, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(53, 19, i => ({ spend: 0.6, produced: i < 11, tier: 2 }))],
      [SONNET, tally(113, 34, i => ({ spend: 0.7, produced: i < 35, tier: 2 }))],
    ]);
    const small = new Map([[OPUS, { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheCreationTokens: 0 }]]);
    const { advice, trial } = deriveModelFit('cowork', you, colleagues, small, rates(OPUS, SONNET, HAIKU), 8.7);
    expect(advice).toMatchObject({ direction: 'save', toModel: SONNET });
    expect(advice!.estSavingUsd).toBeLessThan(MIN_SAVE_USD);
    expect(advice!.savingShare).toBeCloseTo(advice!.estSavingUsd! / 8.7, 6);
    // A proven save is the advice: no untested trial beside it.
    expect(trial).toBeNull();
  });

  it('offers no trial when a cheaper model is already proven', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: true, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 4, i => ({ spend: 5, produced: i < N * 0.6, tier: 2 }))],
      [SONNET, tally(N, 4, i => ({ spend: 1, produced: i < N * 0.6, tier: 2 }))],
    ]);
    const { advice, trial } = deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET, HAIKU));
    expect(advice).toMatchObject({ direction: 'save', toModel: SONNET });
    expect(trial).toBeNull();
  });

  it('says long prompts cost more on Haiku 5.5, and prices them so where the work re-reads heavily', () => {
    const NEW = 'claude-haiku-5-5'; // $0.10 / $0.50, five times that on prompts over 100,000 tokens
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 10, produced: true, tier: 2 }))]]);
    const short = deriveModelFit('cowork', you, new Map(), USAGE(OPUS), rates(OPUS, NEW)).trial!;
    // Opus $75, Haiku 5.5 $1.50.
    expect(short).toMatchObject({ toModel: NEW, longPrompts: 'noted' });
    expect(short.estSavingUsd).toBeCloseTo(73.5, 5);
    // 100M re-read tokens: Opus $50 of $75 is re-reading. Haiku 5.5 is $0.10 x 5 in, $0.50 x 5 out, $0.01 x 5 re-read.
    const heavy = new Map([[OPUS, { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 100_000_000, cacheCreationTokens: 0 }]]);
    const long = deriveModelFit('cowork', you, new Map(), heavy, rates(OPUS, NEW)).trial!;
    expect(long).toMatchObject({ toModel: NEW, longPrompts: 'priced' });
    expect(long.estSavingUsd).toBeCloseTo(75 - 7.5, 5);
    expect(long.priceRatio).toBeCloseTo(3 / 30, 5);
    expect(deriveModelFit('cowork', you, new Map(), heavy, rates(OPUS, HAIKU)).trial).not.toHaveProperty('longPrompts');
  });

  it('works out FinOps savings on Haiku 5.5 the same way', () => {
    const NEW = 'claude-haiku-5-5';
    const flag = (usage: ReturnType<typeof USAGE>) => deriveFlag({ totalSpendUsd: 75 }, { friction: null, sessionCount: 10 }, [OPUS, NEW], usage, rates(OPUS, NEW), { checkFriction: false }, new Map([[OPUS, 75]]))!;
    expect(flag(USAGE(OPUS))).toMatchObject({ targetModel: NEW, longPrompts: 'noted' });
    expect(flag(USAGE(OPUS)).estCeilingUsd).toBeCloseTo(73.5, 5);
    const heavy = new Map([[OPUS, { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 100_000_000, cacheCreationTokens: 0 }]]);
    expect(flag(heavy)).toMatchObject({ targetModel: NEW, longPrompts: 'priced' });
    expect(flag(heavy).estCeilingUsd).toBeCloseTo(67.5, 5);
  });

  it('suggests nothing when the saving would be under the monthly minimum', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: true, tier: 2 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 4, i => ({ spend: 5, produced: i < N * 0.6, tier: 2 }))],
      [SONNET, tally(N, 4, i => ({ spend: 1, produced: i < N * 0.6, tier: 2 }))],
    ]);
    const tiny = new Map([[OPUS, { inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 0, cacheCreationTokens: 0 }]]);
    expect(deriveModelFit('cowork', you, colleagues, tiny, rates(OPUS, SONNET, HAIKU)).advice).toBeNull();
  });

  it('does not claim outcomes are as good when neither model reached them', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: false, tier: 1 }))]]);
    const colleagues = new Map([
      [OPUS, tally(N, 4, () => ({ spend: 5, produced: false, tier: 1 }))],
      [SONNET, tally(N, 4, () => ({ spend: 1, produced: false, tier: 1 }))],
    ]);
    expect(deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET)).advice).toMatchObject({ direction: 'save', metric: null });
  });

  it('hides a model fewer than three colleagues used, and never suggests it on that basis', () => {
    const you = new Map([[OPUS, tally(6, 1, () => ({ spend: 5, produced: true, tier: 2 }))]]);
    const colleagues = new Map([[SONNET, tally(N, 2, () => ({ spend: 1, produced: true, tier: 2 }))]]);
    const { rows, advice } = deriveModelFit('cowork', you, colleagues, USAGE(OPUS), rates(OPUS, SONNET));
    expect(rows.map(r => r.model)).toEqual([OPUS]);
    expect(advice?.direction).not.toBe('save');
  });
});

describe('contextAdvice', () => {
  // 57M cache-read tokens against 0.2M written: the Marco shape (~62% re-reading at Opus 5 rates).
  const heavy = new Map([['claude-opus-5', { inputTokens: 40_000, outputTokens: 200_000, cacheCreationTokens: 1_900_000, cacheReadTokens: 57_000_000 }]]);
  const typical = new Map([['claude-opus-5', { inputTokens: 40_000, outputTokens: 200_000, cacheCreationTokens: 1_900_000, cacheReadTokens: 15_000_000 }]]);
  it('flags someone who re-reads clearly more than colleagues doing the same work', () => {
    const r = contextAdvice(heavy, typical, rates('claude-opus-5'));
    expect(r?.kind).toBe('context');
    expect(r!.rereadShare).toBeGreaterThanOrEqual(REREAD_SHARE_MIN);
    expect(r!.rereadShare - r!.peerRereadShare).toBeGreaterThanOrEqual(REREAD_ABOVE_PEERS);
  });
  it('stays quiet when colleagues re-read just as much (it is how Cowork works)', () => {
    expect(contextAdvice(heavy, heavy, rates('claude-opus-5'))).toBeNull();
  });
  it('stays quiet when re-reading is a minority of the cost, or with no colleagues to compare', () => {
    expect(contextAdvice(USAGE(OPUS), new Map(), rates(OPUS))).toBeNull();
    expect(contextAdvice(heavy, null, rates('claude-opus-5'))).toBeNull();
  });
});

describe('savingWorthIt', () => {
  it('takes $5, or a fifth of the work, never under $1', () => {
    expect(savingWorthIt(5, null)).toBe(true);
    expect(savingWorthIt(3, 10)).toBe(true);    // 30% of the work
    expect(savingWorthIt(2, 10)).toBe(true);    // 20%
    expect(savingWorthIt(1.5, 10)).toBe(false); // 15%
    expect(savingWorthIt(0.9, 2)).toBe(false);  // under $1 even at 45%
    expect(savingWorthIt(null, 10)).toBe(false);
  });
});

describe('built-in tools', () => {
  it("never offers Claude's own connectors or skills, however they are spelt", () => {
    expect(isBuiltInTool('connector', 'memory')).toBe(true);
    expect(isBuiltInTool('connector', 'remote-devices')).toBe(true);
    expect(isBuiltInTool('connector', 'Claude Browser')).toBe(true);
    expect(isBuiltInTool('connector', 'session_info')).toBe(true);
    expect(isBuiltInTool('skill', 'artifact-design')).toBe(true);
    expect(isBuiltInTool('skill', 'run')).toBe(true);
  });
  it('keeps real connectors and org skills', () => {
    expect(isBuiltInTool('connector', 'Google_Drive')).toBe(false);
    expect(isBuiltInTool('connector', 'Slack')).toBe(false);
    expect(isBuiltInTool('connector', 'claude-in-chrome')).toBe(false);
    expect(isBuiltInTool('skill', 'acme-slides:acme-slides')).toBe(false);
    expect(isBuiltInTool('skill', 'anthropic-skills:xlsx')).toBe(false);
  });
});

describe('efficiencyRatio', () => {
  it('is the median of each session against colleagues\' typical session for the same kind of work', () => {
    // Writing: four $1 sessions against colleagues' $2 (0.5 each). Analysis: two $40 sessions against $4 (10 each).
    // Ratios 0.5, 0.5, 0.5, 0.5, 10, 10: the median is 0.5.
    // The old score (each kind's median, weighted by spend) was (4 * 0.5 + 80 * 10) / 84 = 9.55: no longer used.
    expect(efficiencyRatio([
      { spends: [1, 1, 1, 1], peerMedian: 2 },
      { spends: [40, 40], peerMedian: 4 },
    ])).toBeCloseTo(0.5, 6);
    // An even count takes the middle two: 0.5, 1, 1.5, 3 gives 1.25.
    expect(efficiencyRatio([
      { spends: [1, 3], peerMedian: 2 },
      { spends: [2, 6], peerMedian: 2 },
    ])).toBeCloseTo(1.25, 6);
  });
  it("only ranks work that stayed as deep as colleagues' (cheaper because shallower does not count)", () => {
    expect(keepsDepth(0.12, 0.03)).toBe(true);
    expect(keepsDepth(0.31, 0.36)).toBe(true);
    expect(keepsDepth(0, 0.25)).toBe(false);
    expect(keepsDepth(null, 0.2)).toBe(false);
  });
  it('ignores work with nothing to compare, and is null when nothing compares', () => {
    expect(efficiencyRatio([{ spends: [1, 1, 1], peerMedian: null }, { spends: [3], peerMedian: 2 }])).toBeCloseTo(1.5, 6);
    expect(efficiencyRatio([{ spends: [3], peerMedian: 0 }])).toBeNull();
    expect(efficiencyRatio([{ spends: [], peerMedian: 2 }])).toBeNull();
  });
});

describe('index helpers', () => {
  it('counts the fewest people making up half of spend', () => {
    expect(halfSpendCount([50, 30, 10, 10])).toBe(1);
    expect(halfSpendCount([30, 30, 20, 20])).toBe(2);
    expect(halfSpendCount([10, 10, 10])).toBeNull(); // under four people
  });
  it('steps back one month across a year end', () => {
    expect(priorPeriod('2026-01')).toBe('2025-12');
    expect(priorPeriod('2026-10')).toBe('2026-09');
  });
});
