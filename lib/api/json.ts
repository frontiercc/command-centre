// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * JSON from outside, made safe to store. PostgreSQL refuses text holding the
 * NUL character (U+0000), which a pasted binary file can carry, and one such
 * prompt failed the whole batch, file or sync run it arrived in. NUL means
 * nothing in a prompt, so it is removed as the JSON is read. Pure.
 */
const NUL = '\u0000';

/** The same value with NUL removed from every string in it; objects and arrays are changed in place. */
export function withoutNul<T>(value: T): T {
  if (typeof value === 'string') return (value.includes(NUL) ? value.split(NUL).join('') : value) as T;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) value[i] = withoutNul(value[i]);
  } else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const k of Object.keys(o)) o[k] = withoutNul(o[k]);
  }
  return value;
}

/** JSON.parse with NUL removed. Throws SyntaxError on bad JSON, as JSON.parse does. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parseJson<T = any>(text: string): T {
  const value = JSON.parse(text) as T;
  return text.includes('\\u0000') ? withoutNul(value) : value;
}
