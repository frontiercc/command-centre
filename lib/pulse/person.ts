// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Person 360 — a read-only cross-surface assembly of EXISTING data (Cowork
 * Pulse, Developer Pulse, Chat, combined spend). No new writes, no new tables —
 * this purely joins the latest rolling snapshots + the weekly-trend
 * helper (lib/pulse/trends.ts) for one user.
 *
 * Async Drizzle on Postgres.
 */
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { personDepartment } from '@/lib/pulse/department-members';
import { schema } from '@/lib/db/schema';
import { getWeeklySeries, type WeeklyPoint } from '@/lib/pulse/trends';
import { getCoworkCostUsd } from '@/lib/pulse/aggregator';
import { readCodeMetrics, hasCodexData } from '@/lib/pulse/code/vendor-view';
import { chatgptCostUsd } from '@/lib/openai/spend';
import { openaiShown } from '@/lib/sources/openai-visibility';
import { kindClause } from '@/lib/dashboard/product-sql';
import { getTierNames } from '@/lib/pulse/tier-config';
import type { TierNames } from '@/lib/pulse/tier-names';
import { readWorkSessions } from '@/lib/pulse/cowork/work-sessions';
import { visibleVendor } from '@/lib/sources/openai-visibility';

export type SeriesPoint = WeeklyPoint;

export interface Person360 {
  userId: string;
  displayName: string | null;
  department: string | null;
  /** Work Pulse, described: the tier counts, this customer's tier names, and what the person's
   *  sessions produced over the last 30 days (measured; null when nothing could be seen). */
  cowork: {
    tierCounts: { t1: number; t2: number; t3: number };
    tierNames: TierNames;
    produced: { produced: number; measured: number } | null;
  } | null;
  code: {
    spendUsd: number | null; sessions: number; commits: number; autonomy: number | null;
    engagedHours: number | null; linesAdded: number; editAcceptRate: number | null;
  } | null;
  chat: { messages7d: number } | null;
  combinedSpend: {
    codeUsd: number | null; coworkUsd: number; totalUsd: number | null; totalIsPartial?: boolean;
    /** ChatGPT spend, 7 days; null when ChatGPT is not connected or hidden, or has no cost records. */
    chatgptUsd?: number | null;
    /** True when the Code figure includes Codex as well as Claude Code. */
    codeIncludesCodex?: boolean;
  };
  weekly: { codeSpend: SeriesPoint[]; coworkEvents: SeriesPoint[] };
}

const WEEKLY_LOOKBACK = 8;

export async function getPerson360(userId: string): Promise<Person360> {
  const client = await getTypedClient();
  const now = Math.floor(Date.now() / 1000);
  const sevenDaysAgo = now - 7 * 24 * 3600;

  const u = schema.users;
  const userRows = await client
    .select({ display_name: u.display_name })
    .from(u)
    .where(eq(u.id, userId))
    .limit(1);
  const userRow = userRows[0];

  const displayName = userRow?.display_name ?? null;
  const department = await personDepartment(client, userId);

  // Cowork — latest user-scope rolling pulse_metrics row.
  const pm = schema.pulseMetrics;
  const coworkRows = await client
    .select({
      tier_1_count: pm.tier_1_count,
      tier_2_count: pm.tier_2_count,
      tier_3_count: pm.tier_3_count,
    })
    .from(pm)
    .where(and(eq(pm.scope_type, 'user'), eq(pm.scope_id, userId), eq(pm.granularity, 'rolling')))
    .orderBy(desc(pm.computed_at))
    .limit(1);
  const coworkRow = coworkRows[0];

  let cowork: Person360['cowork'] = null;
  if (coworkRow) {
    const sessions = (await readWorkSessions({ since: Math.floor(Date.now() / 1000) - 30 * 86400, vendor: await visibleVendor(null), userIds: [userId] }))
      .filter(s => s.produced !== null);
    cowork = {
      tierCounts: { t1: coworkRow.tier_1_count, t2: coworkRow.tier_2_count, t3: coworkRow.tier_3_count },
      tierNames: await getTierNames(),
      produced: sessions.length > 0 ? { produced: sessions.filter(s => s.produced).length, measured: sessions.length } : null,
    };
  }

  // Code — latest user-scope rolling row: Claude Code and, once it has
  // arrived, Codex (Developer Pulse's All view, lib/pulse/code/vendor-view.ts).
  const shown = await openaiShown();
  const codexPresent = shown && await hasCodexData();
  const codeRows = await readCodeMetrics('all', codexPresent, (cm, only) => client
    .select({
      spend_usd: cm.spend_usd,
      session_count: cm.session_count,
      commit_count: cm.commit_count,
      autonomy_ratio: cm.autonomy_ratio,
      active_time_user_s: cm.active_time_user_s,
      active_time_cli_s: cm.active_time_cli_s,
      lines_added: cm.lines_added,
      edit_accept_count: cm.edit_accept_count,
      edit_reject_count: cm.edit_reject_count,
    })
    .from(cm)
    // 7-day rows: Person 360's Code figures sit beside 7-day Cowork and ChatGPT spend in one total.
    .where(and(eq(cm.scope_type, 'user'), eq(cm.scope_id, userId), eq(cm.granularity, 'rolling_7d'), only))
    .orderBy(desc(cm.computed_at))
    .limit(1));
  const codeRow = codeRows[0];

  const code = codeRow
    ? {
        // spend_usd is `numeric` on Postgres (returned as a STRING) — Number()-coerce at the read site.
        spendUsd: codeRow.spend_usd !== null && codeRow.spend_usd !== undefined ? Number(codeRow.spend_usd) : null,
        sessions: codeRow.session_count,
        commits: codeRow.commit_count,
        autonomy: codeRow.autonomy_ratio,
        engagedHours: (codeRow.active_time_user_s + codeRow.active_time_cli_s) / 3600,
        linesAdded: codeRow.lines_added,
        editAcceptRate: (codeRow.edit_accept_count + codeRow.edit_reject_count) > 0
          ? codeRow.edit_accept_count / (codeRow.edit_accept_count + codeRow.edit_reject_count)
          : null,
      }
    : null;

  // Chat — message count in the last 7 days: Claude Chat (surface 'chat') and
  // ChatGPT Chat (source 'chatgpt_chat'), the dashboard's Chat kind of work.
  const chat_t = schema.coworkMessages;
  const chatRows = await client
    .select({ cnt: sql<number | string>`count(*)` })
    .from(chat_t)
    .where(and(eq(chat_t.user_id, userId), sql.raw(kindClause('chat', 'cowork_messages.')), gte(chat_t.occurred_at, sevenDaysAgo)));
  // Policy B: COUNT(*) comes back as a string on pg.
  const chat = { messages7d: Number(chatRows[0]?.cnt ?? 0) };

  // Combined spend, 7-day window: code (Claude Code and Codex, priced) +
  // Claude Cowork (OTel-priced) + ChatGPT (priced from its cost records).
  const codeUsd = code?.spendUsd ?? null;
  const coworkUsd = await getCoworkCostUsd(userId, sevenDaysAgo, now);
  const chatgptUsd = shown ? await chatgptCostUsd({ since: sevenDaysAgo, userIds: [userId] }) : null;
  const known = coworkUsd + (chatgptUsd ?? 0);

  let totalUsd: number | null;
  let totalIsPartial: boolean | undefined;
  if (codeUsd !== null) {
    totalUsd = codeUsd + known;
  } else if (known > 0) {
    // Code spend unknown but other spend is real. Only a person with coding
    // activity on an unpriced model makes the total an underestimate; someone
    // with no coding activity at all has nothing missing from it.
    totalUsd = known;
    totalIsPartial = code !== null;
  } else {
    totalUsd = null;
  }

  const combinedSpend: Person360['combinedSpend'] = { codeUsd, coworkUsd, totalUsd, chatgptUsd, codeIncludesCodex: codexPresent };
  if (totalIsPartial) combinedSpend.totalIsPartial = true;

  // Weekly 8-week sparkline series.
  const [codeSpend, coworkEvents] = await Promise.all([
    getWeeklySeries('code_metrics', 'user', userId, 'spend_usd', WEEKLY_LOOKBACK),
    getWeeklySeries('pulse_metrics', 'user', userId, 'event_count', WEEKLY_LOOKBACK),
  ]);
  const weekly = { codeSpend, coworkEvents };

  return { userId, displayName, department, cowork, code, chat, combinedSpend, weekly };
}
