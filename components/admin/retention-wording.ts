// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/** The clean-up button on Admin, Data. `archiveSaved` is the saved archive switch, which is what the clean-up follows. */
export function cleanupLabel(archiveSaved: boolean, running: boolean): string {
  if (running) return archiveSaved ? 'Archiving and cleaning up...' : 'Running...';
  return archiveSaved ? 'Archive and clean up now' : 'Run cleanup now';
}

/** Under the retention mode: what goes in both modes (lib/retention/cleanup.ts), naming the products connected. */
export function retentionModeHint(openaiConnected: boolean, openaiOnly: boolean): string {
  const products = openaiOnly ? 'ChatGPT and Codex' : openaiConnected ? 'Claude Code, ChatGPT and Codex' : 'Claude Code';
  return `Both modes delete ${products} usage and spend records past their period.`;
}
