// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Who may see a person's Spend Review: admins and managers for anyone (the
// FinOps rule), and each person for their own (so the advice reads as help,
// not surveillance). "Own" is the linked account, else the same email — the
// rule Person 360 uses for person-level human time.
//
// This rule covers FinOps and Spend Review only. Code and Work Pulse show a
// person's spend under their own visibility rules (viewers organisation-wide,
// contributors their own department), and that is deliberate.
import type { AdminSessionResult } from '@/lib/auth/admin-auth';
import { ownUserId } from '@/lib/auth/own-user';
import { sessionCan } from '@/lib/auth/nav-access';

export async function canViewSpendReview(session: AdminSessionResult, userId: string): Promise<boolean> {
  if (!session.authenticated) return false;
  // Anyone's review needs Spend Review on the caller's role; a person's own
  // review is always theirs to read.
  if (sessionCan(session, 'finops.spendreview')) return true;
  return (await ownUserId(session)) === userId;
}
