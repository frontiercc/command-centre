// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Thinking-off request fields for a configurable model.
 *
 * Some calls run with thinking off because thinking counts against max_tokens
 * and cut replies off (measured on Sonnet 5, see skill-draft.ts). The model is
 * picked by an admin from the live model list, and the way to turn thinking
 * off differs by model:
 * - Opus 5.5 and later, Sonnet 5.6 and later, and the Fable/Mythos line: thinking is
 *   always on and `{type: 'disabled'}` is a 400, so leave `thinking` out and run at low
 *   effort. Newer versions are treated the same: leaving the field out is never refused.
 * - Sonnet 5.5: `{type: 'disabled'}` is a 400; `{type: 'between_tools'}` is the
 *   thinking-off setting (no other thinking field, default effort).
 * - Every other model (Sonnet 5, Haiku 4.5 and 5.5, Opus 4.x and 5): `{type: 'disabled'}`.
 */
import type Anthropic from '@anthropic-ai/sdk';

export interface ThinkingOff {
  thinking?: Anthropic.ThinkingConfigParam;
  /** Merge into output_config when set. */
  effort?: 'low';
}

export function thinkingOff(model: string): ThinkingOff {
  const id = model.toLowerCase();
  // 'claude-opus-5-6' is 5.6; in 'claude-sonnet-5-20260115' the last part is a date, so 5.0.
  const m = /(opus|sonnet)-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?/.exec(id);
  const version = m ? Number(m[2]) + Number(m[3] ?? 0) / 100 : 0;
  const alwaysThinks = /fable|mythos/.test(id) || (m !== null && version >= (m[1] === 'opus' ? 5.05 : 5.06));
  if (alwaysThinks) return { effort: 'low' };
  // The installed SDK types predate 'between_tools'.
  if (/sonnet-5-5/.test(id)) return { thinking: { type: 'between_tools' } as unknown as Anthropic.ThinkingConfigParam };
  return { thinking: { type: 'disabled' } };
}

/**
 * A messages.create request with thinking turned off for its model, merging any effort into the
 * output_config the request already sets. Models that think by default (Haiku 5.5 among them)
 * otherwise spend max_tokens on thinking and can return no text at all; a short reply limit, such
 * as a one-sentence description, then fails nearly every time.
 */
export function withThinkingOff<P extends { model: string }>(params: P): P {
  const off = thinkingOff(params.model);
  const out: Record<string, unknown> = { ...params };
  if (off.thinking) out.thinking = off.thinking;
  if (off.effort) out.output_config = { ...((params as { output_config?: object }).output_config ?? {}), effort: off.effort };
  return out as P;
}
