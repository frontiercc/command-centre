// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// "Worth reviewing" needs a cheaper model to move to: work on the cheapest models is never flagged.
import { describe, it, expect } from 'vitest';
import { deriveFlag } from '@/lib/finance/model-efficiency/flag';
import { cheaperModelExists } from '@/lib/finance/spend-review/model-advice';
import { DEFAULT_RATES } from '@/lib/pulse/code/rates';

const flagFor = (model: string) => deriveFlag(
  { totalSpendUsd: 100 }, { friction: null, sessionCount: 20 }, [model],
  new Map([[model, { inputTokens: 1e6, outputTokens: 1e6, cacheCreationTokens: 0, cacheReadTokens: 0 }]]),
  DEFAULT_RATES, { checkFriction: false }, new Map([[model, 100]]),
);

describe('deriveFlag', () => {
  it('never flags work all on the cheapest model of its vendor', () => {
    expect(flagFor('claude-haiku-5-5')).toBeUndefined();
    expect(flagFor('gpt-6-luna')).toBeUndefined();
  });
  it('still flags work all on a dearer model, whether or not a cheaper one was used', () => {
    expect(flagFor('claude-opus-5')).toMatchObject({ premiumModel: 'claude-opus-5', targetModel: null });
    expect(flagFor('us.anthropic.claude-opus-4-6-v1')).toBeDefined();
  });
  it('looks for a cheaper model from the same vendor, and never an unpriced one', () => {
    expect(cheaperModelExists('gpt-6-astra', DEFAULT_RATES)).toBe(true);
    expect(cheaperModelExists('mystery', DEFAULT_RATES)).toBe(false);
    expect(cheaperModelExists('claude-haiku-5-5', { ...DEFAULT_RATES, 'claude-free': { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 } })).toBe(false);
  });
});
