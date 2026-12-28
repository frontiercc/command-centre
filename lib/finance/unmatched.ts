// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The id FinOps files spend under when it arrived with no person on it: in every total, never one of the people. */
export const UNMATCHED_USER_ID = '(unknown)';

/** How that spend is named where it needs a row, so the rows still add up. */
export const UNMATCHED_LABEL = 'No person on it';

type Users = Array<{ userId: string; totalUsd: number }>;
/** How many people a list holds, that spend left out. */
export const peopleIn = (users: Users): number => users.filter(u => u.userId !== UNMATCHED_USER_ID).length;
/** The part of a list's spend with no person on it. */
export const unmatchedUsd = (users: Users): number => users.reduce((usd, u) => usd + (u.userId === UNMATCHED_USER_ID ? u.totalUsd : 0), 0);
/** A list of people without that spend: a month closed before it was left out of the top spenders still has it. */
export const withoutUnmatched = <T>(users: T): T => (Array.isArray(users) ? users.filter(u => u?.userId !== UNMATCHED_USER_ID) as T : users);
