// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The plain-text summary of a generated report: what the Reports list and the
// box at the top of an open report show. Worked out from the report itself on
// every read, so reports written before a change here read the same way.

const MAX_SUMMARY = 1500;
/** A report without an executive summary shows only its opening. */
const MAX_OPENING = 200;

/** The text under the executive summary heading or, when the report has no such section, its opening. */
export function reportSummary(md: string): string {
  const lines = (md ?? '').split('\n').map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const heading = executiveSummaryHeading(lines[i]);
    if (!heading) continue;
    const rest = lines.slice(i + 1);
    const next = rest.findIndex(heading.endsAt);
    const text = plainText([heading.sameLine, ...(next === -1 ? rest : rest.slice(0, next))]);
    if (text) return shorten(text, MAX_SUMMARY);
  }
  return shorten(plainText(lines.filter((l) => !isBoldLine(l) && !isReportPeriod(l))), MAX_OPENING);
}

const hashes = (l: string) => /^(#{1,6})\s/.exec(l)?.[1].length ?? 0;
const isBoldLine = (l: string) => l.length > 4 && l.startsWith('**') && l.indexOf('**', 2) === l.length - 2;
const isReportPeriod = (l: string) => l.replaceAll('*', '').toLowerCase().startsWith('report period:');

/**
 * Whether a line opens the executive summary ("## 1. Executive summary",
 * "**Executive summary:** text"), any text it carries after a colon, and which
 * line ends the section. A bold line or a deeper heading inside a section that
 * has a # heading belongs to the summary.
 */
function executiveSummaryHeading(line: string): { sameLine: string; endsAt: (l: string) => boolean } | null {
  const level = hashes(line);
  const bold = line.startsWith('**');
  const numbered = /^\d{1,2}\.\s/.test(line);
  if (!level && !bold && !numbered) return null;
  const text = line.slice(level).replaceAll('**', '').trim().replace(/^\d{1,2}\.\s+/, '');
  if (!/^executive summary(?![a-z0-9])/i.test(text)) return null;
  const colon = text.indexOf(':');
  return {
    sameLine: colon === -1 ? '' : text.slice(colon + 1).trim(),
    endsAt: (l) => {
      const h = hashes(l);
      if (level) return h > 0 && h <= level;
      return h > 0 || (bold ? l.startsWith('**') : /^\d{1,2}\.\s/.test(l));
    },
  };
}

function plainText(lines: string[]): string {
  return lines
    .filter((l) => l && !hashes(l) && !/^-{3,}$/.test(l) && !l.startsWith('|'))
    // A bold line on its own is a sentence of the summary, so it ends like one.
    .map((l) => (isBoldLine(l) && !/[.!?:]\*\*$/.test(l) ? `${l}.` : l))
    .map((l) => l.replace(/^(?:[-*+>]|\d{1,3}\.)\s+/, '').replaceAll('**', '').replaceAll('`', ''))
    .map((l) => l.replace(/\*([^*]{1,300})\*/g, '$1').trim())
    .filter(Boolean)
    .join(' ');
}

/** Whole words only: a summary never stops in the middle of one. */
function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
