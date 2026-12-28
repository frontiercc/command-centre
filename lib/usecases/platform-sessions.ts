// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Sessions and measured time per product for every use case, over the same 13
 * completed weeks everywhere: the register, the use case page's Workflow
 * Impact panel and Governance all read them here, so they agree.
 *
 * Every matched session counts once, under the one product it was done in, or
 * as not recorded when nothing says, so the products add up to the total. The
 * product and time are kept with the match (migration 0078), because
 * retention removes the session's own row first; a match without them is
 * looked up. Measured, no model.
 */
import { inArray, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { schema } from '@/lib/db/schema';
import { weekStart, weekStarts } from '@/lib/pulse/period';
import { activeSecondsFromTimestamps, IDLE_GAP_SECS } from '@/lib/pulse/session-active-time';

const WEEK = 7 * 86400;
const WINDOW_WEEKS = 13;

/** SQL naming the product of match row `s` from what is still stored about its session; NULL when nothing is. */
export const KNOWN_PRODUCT = sql.raw(`CASE
    WHEN s.session_id LIKE 'chatgpt:%' THEN 'chatgpt'
    WHEN s.session_id LIKE 'codex:%' THEN 'codex'
    WHEN EXISTS (SELECT 1 FROM cowork_session_stats c WHERE c.session_id = s.session_id) THEN 'cowork'
    WHEN EXISTS (SELECT 1 FROM code_session_stats d WHERE d.session_id = s.session_id) THEN 'code'
    WHEN EXISTS (SELECT 1 FROM cowork_messages m WHERE m.session_id = s.session_id AND m.surface = 'chat') THEN 'chat'
    ELSE (SELECT j.surface FROM use_case_session_judgements j WHERE j.session_id = s.session_id) END`);

/** The gap before each prompt and reply of match row `s`'s Claude Chat conversation. */
const CHAT_GAPS = `(SELECT at, at - LAG(at) OVER (ORDER BY at) AS gap FROM (
        SELECT occurred_at AS at FROM cowork_messages
         WHERE session_id = s.session_id AND surface = 'chat' AND message_type = 'cowork_user_message'
        UNION ALL SELECT occurred_at FROM chat_assistant_meta WHERE conversation_id = s.session_id) e)`;

/**
 * SQL for match row `s`: the last prompt or reply of its Claude Chat conversation, and the working
 * time since the row was last measured. A chat resumed after clean-up has lost its earlier events,
 * so its later time is added to what the row already holds. NULL and 0 for every other product.
 */
export const CHAT_MEASURED_TO = sql.raw(`(SELECT MAX(at) FROM ${CHAT_GAPS} g)`);
export const CHAT_LATER_SECS = sql.raw(`(SELECT COALESCE(SUM(gap), 0) FROM ${CHAT_GAPS} g WHERE gap <= ${IDLE_GAP_SECS} AND at > s.measured_to)`);

/**
 * SQL for the working time of match row `s` from its session's own rows; NULL when not measured.
 * Claude Chat's is worked out as claudeChatSecs does.
 */
export const LIVE_SECS = sql.raw(`(SELECT SUM(x.active_secs) FROM (
    SELECT active_secs FROM cowork_session_stats WHERE session_id = s.session_id
    UNION ALL SELECT active_secs FROM code_session_stats WHERE session_id = s.session_id
    UNION ALL SELECT active_secs FROM chatgpt_session_time WHERE session_id = s.session_id
    UNION ALL SELECT CASE WHEN COUNT(*) > 1 THEN COALESCE(SUM(gap) FILTER (WHERE gap <= ${IDLE_GAP_SECS}), 0) END
      FROM ${CHAT_GAPS} g) x)`);

/**
 * Working time of Claude Chat conversations, measured as ChatGPT's is: the gaps between a
 * conversation's prompts and replies. One with a single event has no measured time and is left out.
 */
export async function claudeChatSecs(sessionIds: string[]): Promise<Map<string, number>> {
  const client = await getTypedClient();
  const rows = await rawAll<{ id: string; times: Array<number | string> }>(client, sql`
    SELECT id, array_agg(at) AS times FROM (
      SELECT session_id AS id, occurred_at AS at FROM cowork_messages
       WHERE surface = 'chat' AND message_type = 'cowork_user_message' AND ${inArray(sql`session_id`, sessionIds)}
      UNION ALL
      SELECT conversation_id, occurred_at FROM ${schema.chatAssistantMeta} WHERE ${inArray(sql`conversation_id`, sessionIds)}) e
     GROUP BY id HAVING COUNT(*) > 1`);
  return new Map(rows.map(r => [r.id, activeSecondsFromTimestamps(r.times.map(Number))]));
}

type Product = 'cowork' | 'code' | 'chat' | 'chatgpt' | 'codex' | 'unrecorded';
const PRODUCTS: Product[] = ['cowork', 'code', 'chat', 'chatgpt', 'codex', 'unrecorded'];

export interface PlatformSessions {
  claude: number;
  /** ChatGPT and Codex together; null when ChatGPT and Codex are hidden. */
  openai: number | null;
}

/** Sessions per product, as the use case page's Workflow Impact panel names them. */
export interface ProductSessions {
  /** Claude Cowork, and Claude in Office and Google. */
  cowork: number;
  /** Claude Code. */
  code: number;
  /** Claude Chat. */
  chat: number;
  /** ChatGPT and Codex; null when ChatGPT and Codex are hidden. */
  chatgpt: number | null;
  codex: number | null;
  /** Sessions no product can be named for: cleaned up before the match kept it, or their person since erased. */
  unrecorded: number;
}

/** One use case's sessions in the window, per vendor and per product: the same sessions, counted two ways. */
export interface UseCaseSessions { platforms: PlatformSessions; products: ProductSessions }

export function noSessions(openaiShown: boolean): UseCaseSessions {
  const openai = openaiShown ? 0 : null;
  return { platforms: { claude: 0, openai }, products: { cowork: 0, code: 0, chat: 0, chatgpt: openai, codex: openai, unrecorded: 0 } };
}

/** Every session shown, whichever product: the figure the products add up to. */
export const sessionTotal = (p: ProductSessions): number =>
  p.cowork + p.code + p.chat + (p.chatgpt ?? 0) + (p.codex ?? 0) + p.unrecorded;

interface Opts { openaiShown: boolean; /** This one only. */ useCaseId?: string }

/** Sessions over the 13 completed weeks, so the register can show which products the work was done in. */
export async function getUseCaseSessions(nowS: number, opts: Opts): Promise<Map<string, UseCaseSessions>> {
  return sessionsInWeeks(weekStarts(nowS - WEEK, WINDOW_WEEKS), opts);
}

/**
 * Sessions this week (not yet in the 13 completed weeks), by the same rules,
 * summed over the products shown. A use case is Piloting on this week's
 * activity too (lib/usecases/lifecycle.ts), so the register shows these beside
 * a 13-week count of 0, labelled as this week's.
 */
export async function getUseCaseSessionsThisWeek(
  nowS: number,
  opts: { openaiShown: boolean },
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [id, { products: p }] of await sessionsInWeeks([weekStart(nowS)], opts)) {
    const n = sessionTotal(p);
    if (n > 0) out.set(id, n);
  }
  return out;
}

/**
 * Use cases with ChatGPT or Codex sessions in the 13 completed weeks or this week. Only asked for
 * while those products are hidden: the stage (lib/usecases/lifecycle.ts) still counts their
 * sessions, so a page that shows 0 beside a stage says the work was in hidden products.
 */
export async function getUseCasesWithHiddenActivity(nowS: number): Promise<Set<string>> {
  const out = new Set<string>();
  const weeks = [...weekStarts(nowS - WEEK, WINDOW_WEEKS), weekStart(nowS)];
  for (const [id, { platforms: p }] of await sessionsInWeeks(weeks, { openaiShown: true })) {
    if ((p.openai ?? 0) > 0) out.add(id);
  }
  return out;
}

const only = (useCaseId: string | undefined) => (useCaseId ? sql`AND use_case_id = ${useCaseId}` : sql``);
const inWeeks = (weeks: number[]) => sql`(${sql.join(weeks.map(w => sql`${w}`), sql`, `)})`;

async function sessionsInWeeks(windowStarts: number[], opts: Opts): Promise<Map<string, UseCaseSessions>> {
  const client = await getTypedClient();
  const rows = await rawAll<{ use_case_id: string; product: Product; n: number | string }>(client, sql`
    WITH s AS (
      SELECT use_case_id, session_id, MAX(product) AS product
        FROM use_case_week_matches
       WHERE session_id <> '' AND week_start IN ${inWeeks(windowStarts)} ${only(opts.useCaseId)}
       GROUP BY use_case_id, session_id
    )
    SELECT use_case_id, COALESCE(product, ${KNOWN_PRODUCT}, 'unrecorded') AS product, COUNT(*) AS n
      FROM s GROUP BY 1, 2`);
  // The weekly counts outlive the matches behind them (someone erased): what they have over the
  // matches is counted as not recorded, so the products add up to the weekly total.
  const totals = await rawAll<{ use_case_id: string; n: number | string }>(client, sql`
    SELECT use_case_id, SUM(session_count) AS n FROM use_case_activation_weeks
     WHERE week_start IN ${inWeeks(windowStarts)} ${only(opts.useCaseId)} GROUP BY 1`);
  const matched = new Map<string, number>();
  for (const r of rows) matched.set(r.use_case_id, (matched.get(r.use_case_id) ?? 0) + Number(r.n));
  const out = new Map<string, UseCaseSessions>();
  for (const r of rows) {
    const uc = out.get(r.use_case_id) ?? noSessions(opts.openaiShown);
    out.set(r.use_case_id, uc);
    const n = Number(r.n);
    if (r.product === 'chatgpt' || r.product === 'codex') {
      if (!opts.openaiShown) continue;
      uc.products[r.product] = (uc.products[r.product] ?? 0) + n;
      uc.platforms.openai = (uc.platforms.openai ?? 0) + n;
    } else {
      uc.products[r.product] += n;
      uc.platforms.claude += n;
    }
  }
  for (const t of totals) {
    const gap = Number(t.n) - (matched.get(t.use_case_id) ?? 0);
    if (gap <= 0) continue;
    const uc = out.get(t.use_case_id) ?? noSessions(opts.openaiShown);
    uc.products.unrecorded += gap;
    out.set(t.use_case_id, uc);
  }
  return out;
}

/** One week's ChatGPT and Codex work, which the weekly counts hold: taken off while those products are hidden. */
export interface HiddenWeek { sessions: number; prompts: number; secs: number }

export async function getHiddenByWeek(weeks: number[], useCaseId?: string): Promise<Map<string, Map<number, HiddenWeek>>> {
  const out = new Map<string, Map<number, HiddenWeek>>();
  if (weeks.length === 0) return out;
  // Time counts in the earliest week a session matched, as the weekly hours count it.
  const rows = await rawAll<{ use_case_id: string; week_start: number | string; n: number | string; prompts: number | string; secs: number | string }>(await getTypedClient(), sql`
    WITH s AS (
      SELECT use_case_id, session_id, week_start, MAX(active_secs) AS active_secs,
             week_start = MIN(week_start) OVER (PARTITION BY use_case_id, session_id) AS is_first
        FROM use_case_week_matches
       WHERE (session_id LIKE 'chatgpt:%' OR session_id LIKE 'codex:%') ${only(useCaseId)}
       GROUP BY use_case_id, session_id, week_start
    )
    SELECT s.use_case_id, s.week_start, COUNT(*) AS n, COALESCE(SUM(j.prompt_count), 0) AS prompts,
           COALESCE(SUM(CASE WHEN s.is_first THEN COALESCE(s.active_secs, ${LIVE_SECS}) END), 0) AS secs
      FROM s LEFT JOIN use_case_session_judgements j ON j.session_id = s.session_id
     WHERE s.week_start IN ${inWeeks(weeks)}
     GROUP BY 1, 2`);
  for (const r of rows) {
    const byWeek = out.get(r.use_case_id) ?? new Map<number, HiddenWeek>();
    out.set(r.use_case_id, byWeek.set(Number(r.week_start), { sessions: Number(r.n), prompts: Number(r.prompts), secs: Number(r.secs) }));
  }
  return out;
}

/** Measured seconds per product; null = not measured. */
export type ProductSecs = Record<Product, number | null>;
/** Measured hours per product; null = not measured (ChatGPT and Codex also null while hidden). */
export type ProductHours = ProductSecs;

/** One use case's measured hours in the window, per vendor and per product. */
export interface UseCaseHours {
  platforms: PlatformHours;
  products: ProductHours;
  /** The same time in seconds, for every product, hidden or not. */
  secs: ProductSecs;
}

export interface PlatformHours {
  /** Measured hours on Claude's sessions; null when none carries measured time. */
  claude: number | null;
  /** ChatGPT and Codex together; null when none carries measured time, or when ChatGPT and Codex are hidden. */
  openai: number | null;
}

/** Hours fine enough to give the seconds back, so a page rounds once, when it shows them (measuredTimeText). */
export function secsToHours(secs: number | null): number | null {
  return secs === null ? null : Math.round((secs / 3600) * 10_000) / 10_000;
}

const addUp = (values: Array<number | null>): number | null =>
  values.reduce<number | null>((sum, v) => (v === null ? sum : (sum ?? 0) + v), null);

/**
 * Measured hours per vendor and per product for every use case, over the same window as
 * getUseCaseSessions. Each session counts in the earliest week it matched, the rule the weekly
 * measured hours use (lib/usecases/impact-rollup.ts): a session first matched before the window is
 * left out here exactly as it is there. A product with no measured time is null, never 0.
 */
export async function getUseCaseHours(nowS: number, opts: Opts): Promise<Map<string, UseCaseHours>> {
  const client = await getTypedClient();
  const rows = await rawAll<{ use_case_id: string; product: Product; secs: number | string | null }>(client, sql`
    WITH s AS (
      SELECT use_case_id, session_id, MAX(product) AS product, MAX(active_secs) AS active_secs
        FROM use_case_week_matches
       WHERE session_id <> '' ${only(opts.useCaseId)}
       GROUP BY use_case_id, session_id
      HAVING MIN(week_start) IN ${inWeeks(weekStarts(nowS - WEEK, WINDOW_WEEKS))}
    )
    SELECT use_case_id, COALESCE(product, ${KNOWN_PRODUCT}, 'unrecorded') AS product, SUM(COALESCE(active_secs, ${LIVE_SECS})) AS secs
      FROM s GROUP BY 1, 2`);
  const secsById = new Map<string, ProductSecs>();
  for (const r of rows) {
    const secs = secsById.get(r.use_case_id) ?? { cowork: null, code: null, chat: null, chatgpt: null, codex: null, unrecorded: null };
    secs[r.product] = r.secs === null ? null : Number(r.secs);
    secsById.set(r.use_case_id, secs);
  }
  return new Map([...secsById].map(([id, secs]) => {
    const shown = opts.openaiShown ? secs : { ...secs, chatgpt: null, codex: null };
    return [id, {
      platforms: {
        claude: secsToHours(addUp([shown.cowork, shown.code, shown.chat, shown.unrecorded])),
        openai: secsToHours(addUp([shown.chatgpt, shown.codex])),
      },
      products: Object.fromEntries(PRODUCTS.map(p => [p, secsToHours(shown[p])])) as ProductHours,
      secs,
    }];
  }));
}

/**
 * The headline time and the part of it no product can be named for. The weekly totals outlive the
 * matches behind them (someone erased, or a session cleaned up before its match kept its time), so
 * the difference is stated rather than left for the parts not to add up. Under a minute is not.
 * With ChatGPT and Codex hidden their time is in neither.
 */
export function measuredTime(weeklySecs: number | null, secs: ProductSecs | undefined, openaiShown = true): { total: number | null; unrecorded: number | null } {
  const parts = secs ? addUp(Object.values(secs)) : null;
  const total = weeklySecs === null && parts === null ? null : Math.max(weeklySecs ?? 0, parts ?? 0);
  const gap = (total ?? 0) - (parts ?? 0);
  const hidden = openaiShown ? 0 : (secs?.chatgpt ?? 0) + (secs?.codex ?? 0);
  return {
    total: total === null || (hidden > 0 && total === hidden) ? null : total - hidden,
    unrecorded: addUp([secs?.unrecorded ?? null, gap >= 60 ? gap : null]),
  };
}
