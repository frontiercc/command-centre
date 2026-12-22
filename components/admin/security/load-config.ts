// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import type { LoadedConfig } from './parts';

/** The stored settings. Throws when the hub does not send them, so an error answer is never read as empty settings. */
export async function loadConfig(): Promise<LoadedConfig> {
  const res = await fetch('/api/config');
  if (!res.ok) throw new Error(`Settings did not load (${res.status})`);
  return await res.json() as LoadedConfig;
}
