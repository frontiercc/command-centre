// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Client-safe: a use case's department names against the departments people are really in. Judging
// compares them exactly, so a name is kept in the spelling people's records use.

const plain = (name: string) => name.trim().toLowerCase();

/** `known`: the real spelling of each name, whatever its capitals; `unknown`: names nobody's record has. */
export function matchDepartments(names: readonly string[], real: readonly string[]): { known: string[]; unknown: string[] } {
  const known = new Set<string>();
  const unknown = new Set<string>();
  for (const raw of names) {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) continue;
    const found = real.includes(name) ? [name] : real.filter(r => plain(r) === plain(name));
    if (found.length > 0) found.forEach(f => known.add(f));
    else unknown.add(name);
  }
  return { known: [...known], unknown: [...unknown] };
}

/** Whether a use case with these departments covers `department`; one with none covers everyone. */
export function coversDepartment(names: readonly string[], department: string): boolean {
  return names.length === 0 || names.some(n => plain(n) === plain(department));
}
