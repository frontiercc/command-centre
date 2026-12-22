// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The limits on what a review compares, suggests and lists.

export const PEER_WINDOW_DAYS = 90;
export const MIN_PEER_USERS = 3;
export const MIN_PEER_SESSIONS = 5;
export const MAX_TOOL_ROUTES = 3;
/** A skill or connector route needs colleagues to use it in at least this share of their sessions of that work. */
export const MIN_TOOL_SESSION_SHARE = 0.1;
/** Routes are only offered on work that is at least this share of the person's spend. */
export const MIN_WORK_SHARE_FOR_ROUTES = 0.1;
export const MAX_SESSIONS_LISTED = 50;
export const MAX_OUTPUTS_PER_SESSION = 5;
