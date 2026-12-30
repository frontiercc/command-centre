// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { plainFieldNames } from '@/lib/anthropic/field-names';

const DATA = { derived: { activeUsersChangeVsLastWeek: '12%' }, codePulse: { sevenDay: { commit_count: '32' } }, useCases: [{ title: 'Board pack', atRisk: 1 }], spend: '$5' };

describe('names of data fields in text a model wrote', () => {
  it('are put in words', () => {
    expect(plainFieldNames('Active users fell 12% (derived.activeUsersChangeVsLastWeek).', DATA)).toBe('Active users fell 12% (active users change vs last week).');
    expect(plainFieldNames('`commit_count` is 32, and codePulse.sevenDay is quiet.', DATA)).toBe('commit count is 32, and seven day is quiet.');
  });
  it('keeps an apostrophe', () => {
    expect(plainFieldNames("codePulse's figures", DATA)).toBe("code pulse's figures");
  });
  it('leaves every other word alone, whatever its shape', () => {
    const t = 'GitHub, iPhone and quarterly_pack: spend is $5 on Board pack.';
    expect(plainFieldNames(t, DATA)).toBe(t);
  });
});
