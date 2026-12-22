// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The colleagues the Spend Review pages share, for as long as a review itself is kept.
import { shareColleagues } from '@/lib/finance/spend-review/peers';
import { FRESH_MS } from '@/lib/finance/spend-review-cache';

export const pageColleagues = shareColleagues(FRESH_MS);
