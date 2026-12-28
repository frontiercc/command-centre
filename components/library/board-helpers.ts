// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Plain helpers the Board's panels share: counts, names and initials in words.
import type { LibraryEntry } from './board-types';

/** A count with thousands separators. */
export const num = (n: number | string) => Number(n).toLocaleString('en-GB');

/** True when any listed entry is used in ChatGPT or Codex. */
export function openaiOnBoard(entries: LibraryEntry[]): boolean {
  return entries.some(e => e.products?.some(p => p !== 'Claude'));
}

export function readWriteLine(e: { reads?: number; writes?: number }): string | null {
  const parts: string[] = [];
  if (e.reads)  parts.push(`${e.reads} reads`);
  if (e.writes) parts.push(`${e.writes} writes`);
  return parts.length ? parts.join(' · ') : null;
}

export function fmt(name: string) {
  return name.replace(/^mcp__/, '').replace(/^anthropic-skills:/, '').replace(/_/g, ' ').replace(':', ' · ');
}

/** "Since 3 Sept 2026": when the earliest use still held was recorded. Empty with no uses. */
export function sinceLabel(s: number | null | undefined): string {
  return s ? `Since ${new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : '';
}

export function initials(name: string | null) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}`.toUpperCase() : name.slice(0, 2).toUpperCase();
}
