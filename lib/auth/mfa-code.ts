// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The second sign-in step takes a 6-digit authenticator code or a recovery code (lib/auth/totp.ts:
// ten letters and digits, shown as ABCDE-FGH23). Client-safe.

/** What was typed or pasted, as the box shows it: letters in capitals, digits and the hyphen. */
export function cleanMfaCode(raw: string): string {
  const code = raw.toUpperCase().replace(/[^A-Z0-9-]/g, '');
  // Some apps copy a 6-digit code as 123-456.
  return /^\d{3}-\d{3}$/.test(code) ? code.replace('-', '') : code.slice(0, 11);
}

/** Whether it is a whole code of either kind. */
export function mfaCodeReady(code: string): boolean {
  return /^\d{6}$/.test(code) || /^[A-Z0-9]{5}-?[A-Z0-9]{5}$/.test(code);
}

/** Why what is in the box cannot be checked yet; null when it can, or the box is empty. */
export function mfaCodeProblem(code: string): string | null {
  if (!code || mfaCodeReady(code)) return null;
  return /^\d{1,5}$/.test(code) ? 'An authenticator code has 6 digits.' : 'A recovery code has 10 letters and digits.';
}
