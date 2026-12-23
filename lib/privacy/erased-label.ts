// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// How an erased person shows in a closed FinOps month or a saved report. Client-safe.
export const ERASED_NAME = 'Erased person';
const ERASED_ID_PREFIX = 'erased-person:';

/** A new id for an erased person's row in a closed month: it stands for no one and opens no page. */
export function newErasedId(): string {
  return `${ERASED_ID_PREFIX}${crypto.randomUUID()}`;
}

export function isErasedId(userId: string): boolean {
  return userId.startsWith(ERASED_ID_PREFIX);
}
