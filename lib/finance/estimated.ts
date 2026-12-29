// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether a month's spend includes an estimate: one rule for the FinOps page, its summary and the
 * reports. Claude Code is priced from its tokens at list price, so a month with any of it does, closed
 * or not; so does one priced through a provider's list rate (`estimated`). Client-safe.
 */
export function includesEstimate(report: {
  estimated: boolean;
  surfaces?: { code: { usd: number | null } };
  costCentres: { users: { codeUsd: number }[] }[];
  unallocated: { users: { codeUsd: number }[] };
}): boolean {
  // An old closed month has no surfaces: its people's figures say the same.
  const code = report.surfaces?.code?.usd
    ?? [...report.costCentres.flatMap(c => c.users), ...report.unallocated.users].reduce((t, u) => t + u.codeUsd, 0);
  return report.estimated || code > 0;
}
