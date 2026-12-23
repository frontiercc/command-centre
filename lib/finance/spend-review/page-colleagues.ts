// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The colleagues the Spend Review pages share, for as long as a review itself is kept.
import { shareColleagues, type ColleaguesSource } from '@/lib/finance/spend-review/peers';
import { FRESH_MS, SPEND_REVIEW_KEYS } from '@/lib/finance/spend-review-cache';
import { newestClear } from '@/lib/kept-figures';

// One per process, for the reason given in spend-review-cache.ts.
const holder = globalThis as unknown as { __spendReviewColleagues?: ColleaguesSource };
export const pageColleagues: ColleaguesSource = (holder.__spendReviewColleagues ??= shareColleagues(FRESH_MS, () => newestClear(SPEND_REVIEW_KEYS)));
