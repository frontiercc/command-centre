// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Where a password reset link points: the first of these saved addresses that is an http or https
 * one (the SSO redirect base URL, then the digest Hub URL), or null, when no reset email can be
 * sent. Client-safe, so Admin → Access & Keys warns by the same rule the route follows.
 */
export function resetLinkOriginFrom(...saved: string[]): string | null {
  for (const value of saved) {
    try {
      const u = new URL(value.trim());
      if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
    } catch { /* empty or malformed: try the next */ }
  }
  return null;
}
