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

/** The retention settings as Admin, Data holds them. */
export interface RetentionSettings {
  retentionCoworkDays: string;
  retentionCodeDays: string;
  retentionOtelDays: string;
  retentionComplianceDays: string;
  retentionChatDays: string;
  retentionErrorDays: string;
  retentionAlertsDays: string;
  retentionAnalyticsDays: string;
  retentionMode: 'strip' | 'purge';
}

/** Whether anything on the page differs from what is saved, which is what a clean-up uses. */
export function retentionChanged(onPage: RetentionSettings, saved: RetentionSettings): boolean {
  return (Object.keys(saved) as Array<keyof RetentionSettings>).some(k => onPage[k] !== saved[k]);
}

/** The question before "Run cleanup now": the saved periods it will use, as lib/retention/cleanup.ts reads them. */
export function cleanupQuestion(saved: RetentionSettings, opts: { archive: boolean; openaiConnected: boolean; openaiOnly: boolean }): string {
  const rows: Array<[string, string, boolean]> = [
    [opts.openaiOnly ? 'ChatGPT' : 'Cowork', saved.retentionCoworkDays, true],
    [opts.openaiOnly ? 'Codex' : 'Code', saved.retentionCodeDays, true],
    ['OTel events', saved.retentionOtelDays, !opts.openaiOnly],
    ['Compliance events', saved.retentionComplianceDays, !opts.openaiOnly],
    ['Chat', saved.retentionChatDays, !opts.openaiOnly],
    ['Error events', saved.retentionErrorDays, true],
    ['Resolved and dismissed alerts', saved.retentionAlertsDays, true],
    ['Adoption analytics', saved.retentionAnalyticsDays, !opts.openaiOnly],
  ];
  const purge = saved.retentionMode === 'purge';
  const usage = `${opts.openaiOnly ? 'ChatGPT and Codex' : opts.openaiConnected ? 'Claude Code, ChatGPT and Codex' : 'Claude Code'} usage and spend`;
  return [
    `Run cleanup now? Everything older than these saved periods is ${purge ? 'deleted' : 'cleaned up'}${opts.archive ? ', after being copied to your archive' : ''}. This cannot be undone.`,
    ...(purge ? [] : [[
      `Loses its content, record kept: prompts and replies, ${opts.openaiOnly ? '' : 'OTel events, Compliance events, '}error events.`,
      `Deleted: ${usage}, skill and connector uses, agent actions, AI judgements, new ways of working, resolved and dismissed alerts${opts.openaiOnly ? '' : ', adoption analytics'}.`,
    ].join('\n')]),
    rows.filter(r => r[2]).map(([label, days]) => `${label}: ${Math.max(7, parseInt(days, 10))} days`).join('\n'),
  ].join('\n\n');
}
