// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres.
import { createHash } from 'node:crypto';
import { getConfigValue, setConfigValue } from '@/lib/config';
import { withoutQueryValues } from '@/lib/db/bad-record';
import { getUserBriefingModel } from '@/lib/anthropic/model';
import Anthropic from '@anthropic-ai/sdk';
import { createAnthropicClient } from '@/lib/anthropic/client';
import { createGroundedJson, GroundingRejectedError, paragraphsShape } from '@/lib/anthropic/grounded-json';
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { buildFrontierView } from '@/lib/pulse/frontier-view';
import { describeWork, kindText } from '@/lib/pulse/briefings/deep-work-facts';
import { buildProductFacts } from '@/lib/pulse/briefings/product-facts';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getTierNames } from '@/lib/pulse/tier-config';
import { tierLines, producedLine } from '@/lib/pulse/briefings/described-facts';
import { getClaudeCredential } from '@/lib/anthropic/credential';
import {
  WEEKLY_BRIEFING_SYSTEM,
  buildWeeklyBriefingUserMessage,
  type WeeklyBriefingContext,
} from './prompts/weekly';

async function getClient(): Promise<Anthropic> {
  const apiKey = await getClaudeCredential();
  if (!apiKey) throw new Error('No AI API key configured');
  return createAnthropicClient(apiKey);
}

function formatDateLabel(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/**
 * Generate and persist a weekly briefing for a single user.
 * Returns the body text on success, throws on failure.
 */
export async function generateUserWeeklyBriefing(
  userId: string,
  periodStart: number,
  periodEnd: number,
  model: string,
  /** Asked once the text is ready: false leaves it unstored. */
  keep: () => Promise<boolean> = async () => true,
): Promise<string> {
  const client = await getTypedClient();
  const u = schema.users;
  const pc = schema.pulseClassifications;
  const cm = schema.coworkMessages;

  const userRows = await client.select({ display_name: u.display_name }).from(u).where(eq(u.id, userId)).limit(1);
  const user = userRows[0];

  const tierRows = await client
    .select({ tier: pc.tier, cnt: sql<number | string>`count(*)` })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(
      eq(pc.user_id, userId), eq(pc.classifier_status, 'classified'),
      gte(cm.occurred_at, periodStart), lt(cm.occurred_at, periodEnd),
    ))
    .groupBy(pc.tier);

  const tierCounts = { 1: 0, 2: 0, 3: 0 };
  for (const row of tierRows) {
    if (row.tier === 1 || row.tier === 2 || row.tier === 3) tierCounts[row.tier] = Number(row.cnt);
  }

  const taskTypeRows = await client
    .selectDistinct({ task_type: pc.task_type })
    .from(pc)
    .innerJoin(cm, eq(cm.id, pc.cowork_message_id))
    .where(and(
      eq(pc.user_id, userId), eq(pc.classifier_status, 'classified'),
      gte(cm.occurred_at, periodStart), lt(cm.occurred_at, periodEnd),
    ));

  // Deep work, measured (the same facts as the frontier boxes). Built with the
  // default viewer, so no AI summary or file name is ever included.
  const deepWork: string[] = [];
  try {
    const view = await buildFrontierView({ userId }, periodEnd);
    const best = view.bestWork[0];
    const names = await getTierNames();
    if (best && best.occurredAt >= periodStart) deepWork.push(`Deepest piece of work this week: ${describeWork(best, names)}`);
    if (view.mainstay?.item) {
      const deepest = (await getTierNames()).t3;
      deepWork.push(`Main kind of ${deepest} work over the last 30 days: ${kindText(view.mainstay.item.taskType)} (${view.mainstay.count} of ${view.mainstay.tier3Sessions} ${deepest} sessions)`);
    }
    for (const c of view.capabilities.filter(c => c.occurredAt >= periodStart)) {
      deepWork.push(`New way of working this week: ${describeWork(c, names)} (${c.capability?.status === 'confirmed' ? 'confirmed' : 'awaiting review'})`);
    }
  } catch (err) {
    console.error('[weekly-briefing] deep-work facts unavailable', err instanceof Error ? err.message : err);
  }

  const tierNames = await getTierNames();
  const ctx: WeeklyBriefingContext = {
    user_id: userId,
    display_name: user?.display_name ?? null,
    period_start_label: formatDateLabel(new Date(periodStart * 1000)),
    period_end_label: formatDateLabel(new Date(periodEnd * 1000)),
    tier_1_count: tierCounts[1],
    tier_2_count: tierCounts[2],
    tier_3_count: tierCounts[3],
    tier_lines: tierLines(tierNames, tierCounts),
    produced_line: await producedLine([userId], periodStart, periodEnd),
    deep_work: deepWork,
    task_types_used: taskTypeRows.map(r => r.task_type),
    products: await buildProductFacts({ periodStart, periodEnd, userIds: [userId] }),
  };

  const userMessage = buildWeeklyBriefingUserMessage(ctx);
  // Every number in the reply must come from the prompt; one retry, then
  // GroundingRejectedError (nothing stored, so last week's briefing stays).
  const { value: parsed } = await createGroundedJson({
    client: await getClient(),
    model,
    maxTokens: 4000,
    system: WEEKLY_BRIEFING_SYSTEM,
    userMessage,
    ...paragraphsShape(3, ['suggestion'] as const),
    cycles: 2, // a refused reply gets one fresh cycle before the job records a failure
  });

  const body = parsed.paragraphs.join('\n\n');
  const now = Math.floor(Date.now() / 1000);

  if (!(await keep())) return body;
  await client.insert(schema.pulseBriefings).values({
    scope_type: 'user',
    scope_id: userId,
    period_start: periodStart,
    period_end: periodEnd,
    body,
    suggestion: parsed.suggestion ?? null,
    model,
    generated_at: now,
  });

  return body;
}

export interface WeeklyBriefingRunResult { users: number; succeeded: number; failed: number; rejected: number }

/** Written at once: one at a time takes more than a day for thousands of people. */
const BRIEFINGS_AT_ONCE = 4;

/** After Claude could not be reached, the run waits before carrying on: ten minutes, then twice as long each time, two hours at most. */
const RETRY_AFTER_S = 10 * 60;
const RETRY_AT_MOST_S = 2 * 3600;
const STUCK_AFTER_WAITS = 5;

/** A run under way, kept in config so a restart carries on with it. `failed` holds hashes, never people's ids. */
interface RunUnderWay { sunday: string; periodStart: number; periodEnd: number; failed: string[]; rejected: number; resumeAt?: number; waits?: number }

const hashOf = (userId: string) => createHash('sha256').update(userId).digest('hex').slice(0, 16);

function readRun(raw: unknown): RunUnderWay | null {
  try {
    const r = JSON.parse(String(raw ?? '')) as RunUnderWay;
    return typeof r.periodStart === 'number' && typeof r.periodEnd === 'number' && Array.isArray(r.failed) ? r : null;
  } catch { return null; }
}

/** Claude did not answer (key, credit, model name, limits, an outage), as against a reply that was no use for this person. */
function claudeUnavailable(err: unknown): boolean {
  // Every error from the Anthropic client carries a status, left undefined when no answer came at all.
  if (!(err instanceof Error) || !('status' in err)) return false;
  const status = err.status as number | undefined;
  return status === undefined || [401, 402, 403, 404, 408, 409, 429].includes(status) || status >= 500
    || (status === 400 && /credit balance|usage limit/i.test(err.message));
}

/**
 * The run to work on now: the one a restart cut short, or this week's, due on
 * Sundays from 22:00 server time. Null when there is nothing to do. A run older
 * than five days is dropped: the next one is about to replace its briefings.
 */
async function currentRun(now: Date): Promise<RunUnderWay | null> {
  const underWay = readRun(await getConfigValue('pulseWeeklyBriefingRun'));
  const nowS = Math.floor(now.getTime() / 1000);
  if (underWay && nowS - underWay.periodEnd < 5 * 24 * 3600) return nowS >= (underWay.resumeAt ?? 0) ? underWay : null;
  if (underWay) await setConfigValue('pulseWeeklyBriefingRun', '');
  if (now.getDay() !== 0 || now.getHours() < 22) return null;
  const sunday = now.toISOString().split('T')[0]; // YYYY-MM-DD
  const lastRun = await getConfigValue('pulseWeeklyBriefingLastRun');
  if (lastRun && lastRun >= sunday) return null;
  return { sunday, periodStart: nowS - 7 * 24 * 3600, periodEnd: nowS, failed: [], rejected: 0 };
}

/**
 * Writes a briefing for everyone active in the run's seven days who has none
 * for it yet, a few at a time. Each person is tried once a week: a failure is
 * noted and last week's briefing stays. When Claude cannot be reached nobody
 * is marked as failed: the run throws, and carries on a little later.
 * Returns null when no run is due, without a Claude key, or when
 * `shouldContinue` stopped it (this Hub no longer runs the jobs).
 */
export async function runWeeklyBriefingJob(
  opts: { now?: Date; shouldContinue?: () => boolean } = {},
): Promise<WeeklyBriefingRunResult | null> {
  const now = opts.now ?? new Date();
  const startedAt = Date.now();
  if (!(await getClaudeCredential())) return null;
  const run = await currentRun(now);
  if (!run) return null;
  const inCharge = () => opts.shouldContinue?.() !== false;
  if (!inCharge()) return null;
  delete run.resumeAt;
  await setConfigValue('pulseWeeklyBriefingRun', JSON.stringify(run));

  const client = await getTypedClient();
  const pc = schema.pulseClassifications;
  const b = schema.pulseBriefings;
  const u = schema.users;
  const forThisRun = and(eq(b.scope_type, 'user'), eq(b.period_start, run.periodStart), eq(b.period_end, run.periodEnd));
  const model = await getUserBriefingModel();
  const [active, written] = await Promise.all([
    client.selectDistinct({ user_id: pc.user_id }).from(pc)
      .where(and(eq(pc.classifier_status, 'classified'), gte(pc.classified_at, run.periodStart), lt(pc.classified_at, run.periodEnd + 1))),
    client.selectDistinct({ user_id: b.scope_id }).from(b).where(forThisRun),
  ]);
  const settled = new Set([...written.map(w => hashOf(w.user_id)), ...run.failed]);
  const waiting = active.map(a => a.user_id).filter(id => !settled.has(hashOf(id)));
  // A different person first each time, so one whose request always times out never blocks the rest.
  if (run.waits) waiting.push(...waiting.splice(0, (run.waits * BRIEFINGS_AT_ONCE) % Math.max(1, waiting.length)));
  if (waiting.length > 0) console.log(`[WeeklyBriefing] ${waiting.length} of ${active.length} briefing(s) to write with ${model}`);

  // Another Hub may have taken over and written this one, or the person been erased, while Claude was answering.
  const keep = (userId: string) => async () => inCharge()
    && (await client.select({ id: b.id }).from(b).where(and(forThisRun, eq(b.scope_id, userId))).limit(1)).length === 0
    && (await client.select({ id: u.id }).from(u).where(eq(u.id, userId)).limit(1)).length > 0;

  const leftAtStart = waiting.length;
  let succeeded = written.length;
  let unavailable: unknown = null;
  // Only a few left, and try after try gets nowhere: it is these requests, not Claude. They count as failed.
  const stuck = (run.waits ?? 0) >= STUCK_AFTER_WAITS && leftAtStart <= BRIEFINGS_AT_ONCE;
  // A worker never throws: the run ends only when all of them have.
  await Promise.all(Array.from({ length: Math.min(BRIEFINGS_AT_ONCE, waiting.length) }, async () => {
    for (let userId = waiting.shift(); userId !== undefined && !unavailable && inCharge(); userId = waiting.shift()) {
      try {
        let kept = false;
        const check = keep(userId);
        await generateUserWeeklyBriefing(userId, run.periodStart, run.periodEnd, model, async () => (kept = await check()));
        if (kept) succeeded++;
      } catch (err) {
        console.error('[WeeklyBriefing] A briefing failed:', err instanceof Error ? withoutQueryValues(err.message) : err);
        if (claudeUnavailable(err) && !stuck) { unavailable = err; return; }
        run.failed.push(hashOf(userId));
        if (err instanceof GroundingRejectedError) run.rejected++;
        // Not saved: the person is tried once more if a restart cuts this run short. Nothing worse.
        if (inCharge()) await setConfigValue('pulseWeeklyBriefingRun', JSON.stringify(run)).catch(() => {});
      }
    }
  }));
  if (!inCharge()) return null;
  if (unavailable) {
    // Counted in a row: anything written since the last wait starts the count again.
    const waits = succeeded > written.length ? 1 : (run.waits ?? 0) + 1;
    const waitS = Math.min(RETRY_AT_MOST_S, RETRY_AFTER_S * 2 ** (waits - 1));
    const resumeAt = Math.floor((now.getTime() + Date.now() - startedAt) / 1000) + waitS;
    await setConfigValue('pulseWeeklyBriefingRun', JSON.stringify({ ...run, waits, resumeAt }));
    throw new Error(`Claude could not be reached; the weekly briefings carry on in ${waitS / 60} minutes: ${unavailable instanceof Error ? unavailable.message : String(unavailable)}`);
  }

  // Done, pass or fail, BEFORE failures are reported: an error must not write everyone's again.
  await setConfigValue('pulseWeeklyBriefingLastRun', run.sunday);
  await setConfigValue('pulseWeeklyBriefingRun', '');
  const failed = run.failed.length;
  console.log(`[WeeklyBriefing] Done. succeeded=${succeeded} failed=${failed} (number check rejected ${run.rejected})`);
  return { users: active.length, succeeded, failed, rejected: run.rejected };
}
