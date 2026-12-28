// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import type { LibraryEntry } from './board-types';

/** The Board's lists, each in the order the server sent: Anthropic's connectors sit among the rest. */
export function boardLists(entries: LibraryEntry[]) {
  const connectors = entries.filter(e => e.type === 'connector' && (e.source === 'org' || e.source === 'anthropic'));
  return {
    skills: entries.filter(e => e.type === 'skill' && e.source === 'org'),
    connectors,
    anthropicConnectorCount: connectors.filter(e => e.source === 'anthropic').length,
    anthropicSkills: entries.filter(e => e.type === 'skill' && e.source === 'anthropic'),
  };
}
