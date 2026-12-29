// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * A new way of working's stored prompt as a page shows it: what the person typed, without the text
 * the products add around it (lib/usecases/prompt-text.ts). It decides nothing about who may see it.
 */
import { cleanPromptText } from '@/lib/usecases/prompt-text';
import { STRIPPED_MARKER } from '@/lib/retention/marker';

/** A prompt's stored opening, cleaned; null when nothing of the person's own is left. */
export function shownPromptPreview(text: string | null): string | null {
  return text === STRIPPED_MARKER ? text : cleanPromptText(text) || null;
}

/** An event's stored text with the prompt it quotes cleaned, or without it when nothing is left. */
export function shownCapabilityBody(body: string | null): string | null {
  const m = body?.match(/^([\s\S]*?)Prompt: "([\s\S]*)"$/);
  if (!m) return body;
  const own = m[2] === STRIPPED_MARKER ? '' : cleanPromptText(m[2]);
  return own ? `${m[1]}Prompt: "${own}"` : m[1].trim() || null;
}
