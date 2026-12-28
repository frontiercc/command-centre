// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A past week's organisation or department row that holds work nobody known today accounts for (an
// erased account's). It can't be added up from people again, so it gains what its people gained.
import type { schema } from '@/lib/db/schema';
import type { CodeMetric } from '@/lib/pulse/code/aggregator/write-metric';
import type { CodeVendor } from '@/lib/pulse/code/aggregator/shared';

export function storedMetric(r: typeof schema.codeMetrics.$inferSelect, vendor?: CodeVendor): CodeMetric {
  return {
    scopeType: r.scope_type, scopeId: r.scope_id, periodStart: r.period_start, periodEnd: r.period_end, granularity: 'week', vendor,
    metrics: {
      spendUsd: r.spend_usd === null ? null : Number(r.spend_usd), inputTokens: r.input_tokens, outputTokens: r.output_tokens,
      cacheHitRatio: r.cache_hit_ratio, autonomyRatio: r.autonomy_ratio, sessionCount: r.session_count,
      repoCount: r.repo_count, commitCount: r.commit_count, frictionIndex: r.friction_index,
    },
    skillLeverage: r.skill_leverage,
    otel: {
      activeTimeUserS: r.active_time_user_s, activeTimeCliS: r.active_time_cli_s, linesAdded: r.lines_added, linesRemoved: r.lines_removed,
      prCount: r.pr_count, editAccept: r.edit_accept_count, editReject: r.edit_reject_count,
    },
  };
}

/** The row with some people's figures added and others' taken out. Ratios and the repository count can't be added up, so they stay. */
export function adjusted(row: CodeMetric, plus: CodeMetric[], minus: CodeMetric[]): CodeMetric {
  const change = (of: (m: CodeMetric) => number) => plus.reduce((n, m) => n + of(m), 0) - minus.reduce((n, m) => n + of(m), 0);
  const count = (of: (m: CodeMetric) => number) => Math.max(0, of(row) + change(of));
  const priced = row.metrics.spendUsd !== null || plus.some(m => m.metrics.spendUsd !== null);
  return {
    ...row,
    metrics: {
      ...row.metrics,
      spendUsd: priced ? Math.max(0, (row.metrics.spendUsd ?? 0) + change(m => m.metrics.spendUsd ?? 0)) : null,
      inputTokens: count(m => m.metrics.inputTokens), outputTokens: count(m => m.metrics.outputTokens),
      sessionCount: count(m => m.metrics.sessionCount), commitCount: count(m => m.metrics.commitCount),
    },
    otel: {
      activeTimeUserS: count(m => m.otel.activeTimeUserS), activeTimeCliS: count(m => m.otel.activeTimeCliS),
      linesAdded: count(m => m.otel.linesAdded), linesRemoved: count(m => m.otel.linesRemoved), prCount: count(m => m.otel.prCount),
      editAccept: count(m => m.otel.editAccept), editReject: count(m => m.otel.editReject),
    },
  };
}
