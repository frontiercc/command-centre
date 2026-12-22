// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle conversion on Postgres.
// Applies the BLESSED CONVERSION PATTERN (see the reference conversion
// lib/db/error-queries.ts): call sites use
// getTypedClient() + schema.<table>, transactions via withTx, error-tolerant
// batches via savepointEach.
//
// The code lives in lib/db/queries/; this file is the one place to import it from.
// Every function is async.
export * from './queries/users';
export * from './queries/events';
export * from './queries/snapshots';
export * from './queries/alerts';
export * from './queries/reports';
export * from './queries/dashboard';
export * from './queries/user-activity';
export * from './queries/cowork';
export * from './queries/user-data';
export * from './queries/db-stats';
export * from './queries/chat';
export * from './queries/message-activity';
