// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** Takes the token counts off a row whose spend its reader may not see: at published prices they give it away. */
export function withoutTokens<T extends object>(row: T): T {
  for (const k of ['input_tokens', 'output_tokens', 'cache_creation_tokens', 'cache_read_tokens']) delete (row as Record<string, unknown>)[k];
  return row;
}
