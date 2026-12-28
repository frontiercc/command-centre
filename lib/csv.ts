// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * One cell of a CSV download: quoted where it needs to be, and text that a spreadsheet would run as a
 * formula (it starts with =, +, -, @, a tab or a return) is marked as text with a leading apostrophe.
 * Prompts and names are typed by people, so any of them can start that way. Numbers stay numbers.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^\s*[=+\-@]|^[\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
