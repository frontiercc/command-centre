// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Product and depth tier names, shared with every part of the page.
import { createContext, useContext } from 'react';
import { surfaceName } from '@/lib/finance/spend-review-format';
import { Tag } from '@/components/precision/ui';
import { tierNamesOr, type TierNames } from '@/lib/pulse/tier-names';
import type { Surface } from '@/components/finance/spend-review/types';

/** With OpenAI connected, products are named "Claude Code", "ChatGPT" and so on. */
export const OpenAiContext = createContext(false);
export function useSurfaceName(): (s: Surface) => string {
  const openai = useContext(OpenAiContext);
  return s => surfaceName(s, openai);
}

/**
 * The organisation's tier names, from this page's own data: Cowork and ChatGPT sessions are
 * judged on the Work Pulse rubric, Code and Codex sessions on the Code rubric. Until the data
 * arrives (or if a name set is missing) the shipped names show.
 */
export const TierNamesContext = createContext<{ cowork?: TierNames | null; code?: TierNames | null } | null>(null);
export function useTierNames(surface: Surface): TierNames {
  const names = useContext(TierNamesContext);
  return tierNamesOr(surface === 'cowork' || surface === 'chatgpt' ? names?.cowork : names?.code);
}

/** Stands in for a first name when only an email is known. */
export const THIS_PERSON = 'This person';
/** The name inside a sentence: "this person" once it is not the first word. */
export const inSentence = (name: string) => (name === THIS_PERSON ? 'this person' : name);

/** Surface as a neutral mono tag: on these pages violet means AI-judged and blue means measured. */
export function SurfacePill({ surface }: { surface: Surface }) {
  return <Tag>{useSurfaceName()(surface)}</Tag>;
}
