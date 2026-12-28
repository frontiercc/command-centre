// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Whether Claude is reading sessions for Use Cases at the moment, so its pages never promise
// activity, suggestions or a re-read that cannot come.
import { getAllConfig } from '@/lib/config';
import { getClaudeCredential } from '@/lib/anthropic/credential';
import { coversDepartment } from '@/lib/usecases/department-names';
import type { UseCase } from '@/lib/usecases/queries';

export type JudgingState = 'on' | 'content_off' | 'no_claude';

export async function judgingState(): Promise<JudgingState> {
  if ((await getAllConfig()).useCasesSuggestUseContent !== 'true') return 'content_off';
  return (await getClaudeCredential()) ? 'on' : 'no_claude';
}

type Scope = Pick<UseCase, 'id' | 'status' | 'departments' | 'surfaces'>;

/**
 * Whether another live use case is judged on some of the same sessions. Archiving one makes those
 * sessions be read again against what is left; with nothing left they are not.
 */
export function sharesSessions(uc: Scope, all: Scope[]): boolean {
  const meet = (a: string[], b: string[], covers: (list: string[], x: string) => boolean) =>
    a.length === 0 || b.length === 0 || a.some(x => covers(b, x));
  return all.some(o => o.id !== uc.id && o.status !== 'archived'
    && meet(uc.departments, o.departments, coversDepartment)
    && meet(uc.surfaces, o.surfaces, (list, x) => list.includes(x)));
}
