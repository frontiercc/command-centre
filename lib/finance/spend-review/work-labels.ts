// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The name and definition shown for each kind of work.
import { formatTaskType } from '@/lib/pulse/events/capability';
import { codeWorkTypeLabel, codeWorkTypeDefinition } from '@/lib/pulse/code/work-type-labels';
import { getCodeWorkTypeDefinitions } from '@/lib/pulse/code/tier-config';
import type { ReviewSurface } from '@/lib/finance/spend-review/types';

/** Codex is judged on Claude Code's kinds of work, ChatGPT on Cowork's. */
export const codeLike = (s: ReviewSurface) => s === 'code' || s === 'codex';

/** The rubric's definition of each Code kind of work, as configured now. */
type CodeDefs = Map<string, string>;

export function loadCodeDefs(): Promise<CodeDefs> {
  return getCodeWorkTypeDefinitions();
}

export function workLabel(surface: ReviewSurface, workKey: string | null, codeDefs?: CodeDefs): string {
  if (!workKey) return 'Not classified yet';
  if (codeLike(surface)) return codeWorkTypeLabel(workKey, codeDefs?.get(workKey));
  // Sentence case: "Autonomous workflow", not "Autonomous Workflow".
  const label = formatTaskType(workKey);
  return label.charAt(0) + label.slice(1).toLowerCase();
}

/** What the classifier was told a kind of work covers (Code only; the Cowork labels carry their own meaning). */
export function workDefinition(surface: ReviewSurface, workKey: string | null, codeDefs?: CodeDefs): string | null {
  return codeLike(surface) && workKey ? codeWorkTypeDefinition(workKey, codeDefs?.get(workKey)) : null;
}
