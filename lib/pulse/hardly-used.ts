// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * So What's "people who have hardly used it", for Developer Pulse and Work Pulse alike.
 *
 * The page decides who is looked at (people who have used its tools); what they do in EVERY product
 * recorded for the vendor in view decides whether they count. Someone who tried Claude Code once and
 * works in Cowork every day has not wasted a Claude seat, so they are never counted. Left out
 * entirely: people an admin deactivated, and anyone first seen in the last 30 days, who has had no
 * chance yet. Someone the daily clean-up switched off for not using anything is exactly who this counts.
 */
import { sql, type SQL } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { getConfigValue } from '@/lib/config';
import { codeSessionVendorClause, promptClause, vendorClause } from '@/lib/dashboard/product-sql';
import { isWorkPulseSurface } from '@/lib/pulse/work-surfaces';
import type { Vendor } from '@/lib/dashboard/vendor';
import { removedByAdminSql } from '@/lib/pulse/removed-people';

const DAY = 86_400;
/** How far back use is looked for. */
export const HARDLY_USED_DAYS = 90;
/** Sessions, or different days, in that time that make someone a user. */
const ENOUGH = 2;
/** Someone first seen more recently than this is still starting. */
export const NEW_PERSON_DAYS = 30;

/** Whose tools the page is about: the coding tools, or everything on Work Pulse. */
export type HardlyUsedPage = 'code' | 'work';

export interface HardlyUsed {
  page: HardlyUsedPage;
  vendor: Vendor;
  people: number;
  /** How many of them have used a Claude product, so hold a Claude seat. 0 in the OpenAI view. */
  claudeSeats: number;
  /** claudeSeats times the seat price an admin has set. Null with no price, or no Claude seat among them. */
  costAMonth: number | null;
  days: number;
}

/** Whether user `u` has used the page's tools, from one vendor, before `before`. One index look-up a person. */
function usedPage(page: HardlyUsedPage, vendor: 'claude' | 'openai', before: number): SQL {
  return page === 'code'
    ? sql`EXISTS (SELECT 1 FROM code_session_stats css WHERE css.user_id = u.id AND css.first_at < ${before}
        AND ${sql.raw(codeSessionVendorClause(vendor, 'css.'))})`
    : sql`EXISTS (SELECT 1 FROM cowork_messages cm WHERE cm.user_id = u.id AND cm.message_type = 'cowork_user_message'
        AND ${isWorkPulseSurface(sql`cm.surface`, true)} AND ${sql.raw(vendorClause(vendor, 'cm.'))} AND cm.occurred_at < ${before})`;
}

/** Null when nobody counts. */
export async function getHardlyUsed(page: HardlyUsedPage, vendor: Vendor, nowS = Math.floor(Date.now() / 1000)): Promise<HardlyUsed | null> {
  const since = nowS - HARDLY_USED_DAYS * DAY;
  const settled = nowS - NEW_PERSON_DAYS * DAY;
  const tried = vendor === 'all'
    ? sql`(${usedPage(page, 'claude', settled)} OR ${usedPage(page, 'openai', settled)})`
    : usedPage(page, vendor, settled);
  const prompts = sql`cm.user_id = c.id AND cm.occurred_at >= ${since} AND ${sql.raw(promptClause('cm.'))} AND ${sql.raw(vendorClause(vendor, 'cm.'))}`;
  const codeSessions = sql`css.user_id = c.id AND css.last_at >= ${since} AND ${sql.raw(codeSessionVendorClause(vendor, 'css.'))}`;
  // Anthropic's daily figures per person, for use no prompt was recorded for.
  const reported = vendor === 'openai' ? sql`` : sql`
      AND (SELECT COUNT(DISTINCT s.snapshot_date) FROM analytics_snapshots s
           WHERE s.user_id = c.id AND s.snapshot_date >= ${new Date(since * 1000).toISOString().slice(0, 10)}
             AND COALESCE(s.messages_sent, 0) + COALESCE(s.conversations, 0) + COALESCE(s.surface_chat, 0) + COALESCE(s.surface_code, 0) + COALESCE(s.surface_cowork, 0) > 0) < ${ENOUGH}`;
  // One person at a time, by index: their first and last use in the window. Two different days make
  // them a user, which settles almost everyone; only somebody with a single day has its sessions
  // counted. Never a read of everyone's prompts.
  const rows = await rawAll<{ people: number | string; claude: number | string }>(await getTypedClient(), sql`
    WITH candidates AS MATERIALIZED (
      SELECT u.id FROM users u
      WHERE NOT ${removedByAdminSql()}
        AND (u.first_seen_at IS NULL OR u.first_seen_at < ${settled}) AND ${tried}
    ),
    counted AS (
      SELECT c.id FROM candidates c
      CROSS JOIN LATERAL (
        SELECT MIN(day) AS first_day, MAX(day) AS last_day FROM (
          (SELECT cm.occurred_at / ${DAY} AS day FROM cowork_messages cm WHERE ${prompts} ORDER BY cm.occurred_at LIMIT 1)
          UNION ALL (SELECT cm.occurred_at / ${DAY} FROM cowork_messages cm WHERE ${prompts} ORDER BY cm.occurred_at DESC LIMIT 1)
          UNION ALL (SELECT MIN(GREATEST(css.first_at, ${since})) / ${DAY} FROM code_session_stats css WHERE ${codeSessions})
          UNION ALL (SELECT MAX(css.last_at) / ${DAY} FROM code_session_stats css WHERE ${codeSessions})
        ) d
      ) used
      WHERE CASE WHEN used.first_day IS NULL THEN TRUE
                 WHEN used.first_day <> used.last_day THEN FALSE
                 ELSE (SELECT COUNT(*) FROM (
                         SELECT cm.session_id FROM cowork_messages cm WHERE ${prompts}
                         UNION SELECT css.session_id FROM code_session_stats css WHERE ${codeSessions}
                       ) one_day) < ${ENOUGH} END
      ${reported}
    )
    SELECT COUNT(*) AS people,
           COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM cowork_messages cm WHERE cm.user_id = c.id
                                AND ${sql.raw(promptClause('cm.'))} AND ${sql.raw(vendorClause('claude', 'cm.'))})
                               OR EXISTS (SELECT 1 FROM code_session_stats css WHERE css.user_id = c.id
                                AND ${sql.raw(codeSessionVendorClause('claude', 'css.'))})) AS claude
    FROM counted c
  `);
  const people = Number(rows[0]?.people ?? 0);
  if (people === 0) return null;
  const claudeSeats = vendor === 'openai' ? 0 : Number(rows[0].claude);
  const price = Number(await getConfigValue('finopsSeatPriceMonthly'));
  return {
    page, vendor, people, claudeSeats,
    // Never invented: no price set, no cost shown.
    costAMonth: claudeSeats > 0 && Number.isFinite(price) && price > 0 ? claudeSeats * price : null,
    days: HARDLY_USED_DAYS,
  };
}

const PRODUCTS: Record<Vendor, string> = { all: 'any AI tool', claude: 'any Claude product', openai: 'ChatGPT or Codex' };
const TRIED: Record<HardlyUsedPage, Record<Vendor, string>> = {
  code: { all: 'a coding tool', claude: 'Claude Code', openai: 'Codex' },
  work: { all: 'Claude or ChatGPT', claude: 'Claude', openai: 'ChatGPT' },
};

/** The card's words, the same on both pages. */
export function hardlyUsedWords(h: HardlyUsed): { headline: string; body: string[]; caption: string } {
  const n = h.people.toLocaleString('en-GB');
  const one = h.people === 1;
  const body = [
    `${n} ${one ? 'person has' : 'people have'} used ${TRIED[h.page][h.vendor]} at some point, and had fewer than two sessions in ${PRODUCTS[h.vendor]} in the last ${h.days} days.`,
  ];
  if (h.claudeSeats > 0) {
    const seats = h.claudeSeats === h.people ? 'that is'
      : `the ${h.claudeSeats.toLocaleString('en-GB')} of them who ${h.claudeSeats === 1 ? 'has used Claude comes to' : 'have used Claude come to'}`;
    body.push(h.costAMonth === null
      ? 'What that costs is not shown because no seat price is set on Admin → System.'
      : `At the Claude seat price an admin has set, ${seats} an estimated $${Math.round(h.costAMonth).toLocaleString('en-GB')} a month (the price times these people).`);
  }
  return {
    headline: `Decide what to do about ${n} ${one ? 'person who has' : 'people who have'} hardly used ${PRODUCTS[h.vendor]}.`,
    body,
    caption: `Counted from sessions in every product recorded here, over the last ${h.days} days. People first seen in the last ${NEW_PERSON_DAYS} days and people an admin deactivated are left out.`,
  };
}

/** Saved with a decision's figure, so a count made the older way is never compared with this one. */
export const HARDLY_USED_BASIS = 'every_product';
export const HARDLY_USED_NOT_COMPARABLE = 'This is now counted across every product, so it cannot be compared with the figure when you decided.';
