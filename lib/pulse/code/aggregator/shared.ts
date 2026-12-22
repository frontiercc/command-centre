// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Windows, scope names and types the Developer Pulse aggregation shares.
import type { getTypedClient } from '@/lib/db/client';

const DAY = 24 * 60 * 60;
/** Developer Pulse's headline window: the last 30 days, compared with the 30 days before. */
export const ROLLING_WINDOW_DAYS = 30;
export const ROLLING_WINDOW = ROLLING_WINDOW_DAYS * DAY;
/** The weekly readers' window (the This week in Code briefing, the dashboard briefing, Person 360). */
export const SEVEN_DAYS = 7 * DAY;
export const ORG_SCOPE_ID = 'org';

/**
 * The snapshot kinds the hourly run writes. 'rolling' is the last 30 days,
 * 'rolling_prior' the 30 days before that, 'rolling_7d' the last 7 days; all
 * three append a fresh row each run. 'week' is one upserted row per calendar week.
 */
export type CodeMetricGranularity = 'rolling' | 'rolling_prior' | 'rolling_7d' | 'week';

export type TypedClient = Awaited<ReturnType<typeof getTypedClient>>;

/** Completed weeks the per-product weekly rows are kept up to date over. */
export const PAST_VENDOR_WEEKS = 13;
export const WEEK = 7 * 24 * 60 * 60;

/** The three per-product views code_metrics_vendor holds. */
export type CodeVendor = 'all' | 'claude' | 'openai';
