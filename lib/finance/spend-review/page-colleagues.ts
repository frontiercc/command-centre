// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The colleagues the Spend Review pages share, for as long as a review itself is kept.
import { shareColleagues, type ColleaguesSource } from '@/lib/finance/spend-review/peers';
import { FRESH_MS } from '@/lib/finance/spend-review-cache';

// One per process, for the reason given in spend-review-cache.ts.
const holder = globalThis as unknown as { __spendReviewColleagues?: ColleaguesSource };
export const pageColleagues: ColleaguesSource = (holder.__spendReviewColleagues ??= shareColleagues(FRESH_MS));
