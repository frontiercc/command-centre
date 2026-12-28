// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

const FAILED = "That didn't save. Try again.";

/**
 * Marks a Team Coaching action done, or undoes it. Null when it saved, otherwise the message to
 * show: the server's own where it gave one.
 */
export async function saveCoachingAction(
  url: string,
  mode: 'done' | 'undo',
  body: { department: string; key: string; note: string | null },
): Promise<string | null> {
  const r = await fetch(url, {
    method: mode === 'done' ? 'POST' : 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => null);
  if (r?.ok) return null;
  const answer = (await r?.json().catch(() => null)) as { error?: unknown } | null | undefined;
  return typeof answer?.error === 'string' && answer.error ? answer.error : FAILED;
}
