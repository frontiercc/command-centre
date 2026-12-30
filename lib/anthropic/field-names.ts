// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The names of the data's own fields that no person would write: activeUsersThisWeek, commit_count. */
function codeNames(data: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(data)) data.forEach(v => codeNames(v, into));
  else if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data)) {
      if (/[a-z0-9][A-Z]|_/.test(key)) into.add(key);
      codeNames(value, into);
    }
  }
  return into;
}

const inWords = (name: string) => name.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();

/**
 * Text a model wrote, with any field name from the data it was given put in words: "derived.
 * activeUsersChangeVsLastWeek" reads "active users change vs last week". Only names in `data` change.
 */
export function plainFieldNames(text: string, data: unknown): string {
  const names = codeNames(data);
  return text.replace(/([`'"])([A-Za-z]\w*(?:\.[A-Za-z]\w*)*)\1|\b[A-Za-z]\w*(?:\.[A-Za-z]\w*)*/g, (whole, _quote, quoted?: string) => {
    const last = (quoted ?? whole).split('.').pop()!;
    return names.has(last) ? inWords(last) : whole;
  });
}
