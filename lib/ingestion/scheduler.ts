// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { getAllConfig, getConfigValue, setConfigValue } from '@/lib/config';
import { runComplianceSyncJob } from '@/lib/compliance/job';
import { ingestAnalyticsSnapshots } from '@/lib/anthropic/analytics';
import { runRetentionJob } from '@/lib/retention/job';
import { runJob, JOB_SKIPPED, JOB_DISABLED, type JobResult } from '@/lib/ingestion/job-runs';
import { isDepartmentSyncActive, departmentSyncDue, runDepartmentSync } from '@/lib/directory/department-sync';
import { deleteExpiredSessions } from '@/lib/db/admin-queries';
import { runClassifierJob } from '@/lib/pulse/classifier';
import { runAuditDrawJob } from '@/lib/pulse/audit/cycle';
import { runHourlyAggregation, runDailyAggregation } from '@/lib/pulse/aggregator';
import { runCoworkSessionAggJob } from '@/lib/pulse/cowork/session-aggregator';
import { runCodeHourlyAggregation } from '@/lib/pulse/code/aggregator';
import { runCodeClassifierJob } from '@/lib/pulse/code/classifier';
import { drainJob } from '@/lib/pulse/drain';
import { runGithubSync } from '@/lib/pulse/code/github-sync';
import { generateCodeBriefing } from '@/lib/pulse/code/briefing';
import { runWeeklyBriefingJob } from '@/lib/pulse/briefings/weekly';
import { runCioBriefingJob } from '@/lib/pulse/briefings/cio';
import { runUserCleanup } from '@/lib/jobs/user-cleanup';
import { runDigestJob } from '@/lib/digest/schedule';
import { runUseCaseTrackerJob } from '@/lib/usecases/tracker';
import { runProcessMiningJob } from '@/lib/usecases/process-mining';
import { runFinanceDriftAlert } from '@/lib/alerts/finance-alerts';
import { runAlertSlackSweepJob } from '@/lib/alerts/slack-sweep';
import { runSystemHealthAlertsJob } from '@/lib/alerts/system-health-alerts';
import { getClaudeCredential } from '@/lib/anthropic/credential';

let schedulerRunning = false;
let schedulerTimeout: NodeJS.Timeout | null = null;
// Bumped by every startScheduler()/stopScheduler() call. A runCycle() captures
// the generation it started under; if a stop/start pair (the leader election
// demoting then re-electing this instance) happens while it's still awaiting
// a job, its captured generation is now stale by the time it returns, and it
// must not re-arm the polling timer — otherwise the stale cycle's timer and
// the new cycle's timer both end up scheduled, running two loops in one
// process.
let schedulerGeneration = 0;

/** Jobs started beside the cycle that have not finished yet, by name. */
const besideRunning = new Set<string>();

/**
 * Starts a job beside the cycle instead of in it, for work that waits on Claude or another service
 * or can take minutes: one slow job must never hold up the rest. Does nothing while the last run
 * is still going. runJob records the real outcome when it ends, as for any job.
 */
function startJob(name: string, label: string, fn: () => Promise<JobResult>): Promise<void> | undefined {
  if (besideRunning.has(name)) return undefined;
  besideRunning.add(name);
  return runJob(name, label, fn).finally(() => { besideRunning.delete(name); });
}

/**
 * The retention clean-up copies to the archive beside the cycle, which can take long on a first
 * run, but deletes in its place in the cycle: the classifiers and the figures made from their grades
 * must not run while the rows they read are going. `go` is set while it waits for that place, and
 * `deleting` from then until it ends.
 */
const cleanup: { run?: Promise<void>; go?: (yes: boolean) => void; deleting: boolean } = { deleting: false };
// Session descriptions run alongside the cycle, never inside it (see runCycle).
let descriptionRunInFlight = false;
let judgeRunInFlight = false;
let outcomeRunInFlight = false;
let anomalyRunInFlight = false;
// The page-figures refresh runs alongside the cycle too; its cadence is kept in memory because
// what it refreshes is kept in memory (lib/kept-figures.ts).
let codeUsageInFlight = false;
// Background indexes (lib/db/background-indexes.ts) are checked once per scheduler start.
let backgroundIndexesChecked = false;
let specStepsChecked = false;
let codeUsageLastAt = 0;
const CODE_USAGE_EVERY_MS = 5 * 60 * 1000;
let keptRefreshInFlight = false;
let keptRefreshLastAt = 0;
// The drift check reads Anthropic's cost, which Anthropic refreshes every 4 to 24 hours.
let financeDriftLastAt = 0;
const FINANCE_DRIFT_EVERY_MS = 60 * 60 * 1000;

/**
 * How long each classifier may grade in one cycle. They stay in the cycle, not
 * beside it, because the figures made after them read their grades. With work
 * still waiting they run again in the very next cycle, not at their usual interval,
 * so a backlog clears quickly while the other jobs still get their turn.
 */
const CLASSIFIER_DRAIN_BUDGET_MS = 60_000;

/** How long one run of the first-time answer checks or use case judging may go on. They run beside the cycle. */
const BULK_RUN_BUDGET_MS = 10 * 60_000;

/** Jobs that stopped with work still waiting: due again next cycle, whatever their interval. Lost on a restart, which costs one interval. */
const moreToDo = new Set<string>();

function notDueYet(job: string, lastRun: string | undefined, intervalMs: number): boolean {
  if (moreToDo.delete(job)) return false;
  return !!lastRun && lastRun >= new Date(Date.now() - intervalMs).toISOString();
}

/** Says yes until BULK_RUN_BUDGET_MS has passed or this instance stops being the one that runs the jobs. */
function whileInTime(generation: number): () => boolean {
  const until = Date.now() + BULK_RUN_BUDGET_MS;
  return () => Date.now() < until && generation === schedulerGeneration;
}

/**
 * Start the polling scheduler. Runs compliance ingestion on the configured interval.
 * Analytics runs once daily (checked on each cycle).
 */
export function startScheduler(): void {
  if (schedulerRunning) return;
  schedulerRunning = true;
  schedulerGeneration++;
  console.log('[Scheduler] Started');
  runCycle();
}

export function stopScheduler(): void {
  schedulerRunning = false;
  schedulerGeneration++;
  // A clean-up waiting to delete stops here, and gives up its lock to whichever copy runs the jobs next.
  cleanup.go?.(false);
  cleanup.go = undefined;
  if (schedulerTimeout) {
    clearTimeout(schedulerTimeout);
    schedulerTimeout = null;
  }
  console.log('[Scheduler] Stopped');
}

/**
 * Whether to start a session-description run now (hourly; never while one is
 * still in flight). Marks the run as started when it returns true. Never
 * throws: a config read failure just skips this cycle.
 */
async function claimSessionDescriptionRun(): Promise<boolean> {
  try {
    if (descriptionRunInFlight) return false;
    if (await getConfigValue('pulseEnabled') === 'false') return false;
    // The slot also runs the by-hand estimates, so it is
    // skipped only when both jobs are switched off.
    if (await getConfigValue('pulseSessionDescriptionsEnabled') === 'false'
      && await getConfigValue('humanTimeEnabled') !== 'true') return false;
    const lastRun = await getConfigValue('pulseSessionDescriptionsLastRun');
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneHourAgo) return false;
    descriptionRunInFlight = true;
    await setConfigValue('pulseSessionDescriptionsLastRun', new Date().toISOString());
    return true;
  } catch (err) {
    descriptionRunInFlight = false; // set just before the write that failed: leaving it would stop the job until a restart
    console.error('[Scheduler] Could not check session descriptions:', err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Whether to start a use case judging run now (hourly, never while one is in
 * flight; a changed use case clears the last-run time so the next cycle runs
 * it). Marks the run as started when it returns true. Never throws.
 */
async function claimUseCaseJudgeRun(): Promise<boolean> {
  try {
    if (judgeRunInFlight) return false;
    if (await getConfigValue('useCasesEnabled') !== 'true') return false;
    const lastRun = await getConfigValue('useCaseJudgeLastRun');
    if (notDueYet('use_case_session_judge', lastRun, 60 * 60_000)) return false;
    judgeRunInFlight = true;
    await setConfigValue('useCaseJudgeLastRun', new Date().toISOString());
    return true;
  } catch (err) {
    judgeRunInFlight = false; // set just before the write that failed: leaving it would stop the job until a restart
    console.error('[Scheduler] Could not check use case judging:', err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Whether to start a reply-outcome run now (hourly, never while one is in
 * flight). Marks the run as started when it returns true. Never throws.
 */
async function claimReplyOutcomeRun(): Promise<boolean> {
  try {
    if (outcomeRunInFlight) return false;
    if (await getConfigValue('replyOutcomesEnabled') === 'false') return false;
    const lastRun = await getConfigValue('replyOutcomesLastRun');
    if (notDueYet('reply_outcomes', lastRun, 60 * 60_000)) return false;
    outcomeRunInFlight = true;
    await setConfigValue('replyOutcomesLastRun', new Date().toISOString());
    return true;
  } catch (err) {
    outcomeRunInFlight = false; // set just before the write that failed: leaving it would stop the job until a restart
    console.error('[Scheduler] Could not check reply outcomes:', err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * Whether to start the daily anomaly detection run now (once a day, never
 * while one is still in flight, never without a Claude API key: it is a model
 * call). Marks the run as started when it returns true. Never throws.
 */
async function claimAnomalyDetectionRun(): Promise<boolean> {
  try {
    if (anomalyRunInFlight) return false;
    if (!(await getClaudeCredential())) return false;
    // Nothing to raise when every alert type the detector produces is off on
    // Admin → Risk Scoring, so make no model call.
    const cfg = await getAllConfig();
    if (!cfg.riskAlertAnomalyEnabled && !cfg.riskAlertPolicyEnabled && !cfg.riskAlertAdoptionEnabled && !cfg.riskAlertRiskEnabled) return false;
    const lastRun = await getConfigValue('anomalyDetectionLastRun');
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneDayAgo) return false;
    anomalyRunInFlight = true;
    await setConfigValue('anomalyDetectionLastRun', new Date().toISOString());
    return true;
  } catch (err) {
    anomalyRunInFlight = false; // set just before the write that failed: leaving it would stop the job until a restart
    console.error('[Scheduler] Could not check anomaly detection:', err instanceof Error ? err.message : err);
    return false;
  }
}

async function runCycle(): Promise<void> {
  const generation = schedulerGeneration;
  if (!schedulerRunning) return;

  const intervalMs = parseInt(await getConfigValue('ingestIntervalSeconds') || '60', 10) * 1000;

  // Every job runs through runJob (lib/ingestion/job-runs.ts): a job that was
  // not due returns JOB_SKIPPED and writes nothing; a job that ran records its
  // success or its failure (with the error) in job_runs, so a job that keeps
  // failing is visible instead of only printing to the container log.
  // test/scheduler-job-coverage.test.ts fails if a job bypasses runJob.
  //
  // Awaited jobs run one after the other, in an order that matters: the
  // classifiers before the figures made from them, the department sync before
  // the department figures. Each is bounded. A job nothing else here waits for,
  // and whose length grows with the number of people, goes through startJob.

  // Compliance sync (interval-gated internally; no-op without a key). A run
  // that reports errors (e.g. a rejected key) counts as a failure.
  startJob('compliance_sync', 'Compliance sync', async () => {
    const result = await runComplianceSyncJob();
    if (result.skipped) return JOB_SKIPPED;
    const errs = [...(result.chat?.errors ?? []), ...(result.sessions?.errors ?? []), ...(result.activity?.errors ?? [])];
    if (errs.length > 0) throw new Error(`Compliance sync errors: ${errs.join('; ')}`);
  });

  // Claude Code and Cowork daily totals (lib/pulse/code/usage-daily.ts, lib/pulse/cowork/usage-daily.ts):
  // every five minutes, add the model calls that arrived since the last run to the daily totals the
  // pages read. One after the other, so they never compete for the database.
  // STARTED, NOT AWAITED: the first run builds every day and must not hold up the jobs after it.
  if (!codeUsageInFlight && Date.now() - codeUsageLastAt >= CODE_USAGE_EVERY_MS) {
    codeUsageInFlight = true;
    codeUsageLastAt = Date.now();
    const indexes = backgroundIndexesChecked ? Promise.resolve() : runJob('background_indexes', 'Background indexes', async () => {
      const { ensureBackgroundIndexes } = await import('@/lib/db/background-indexes');
      await ensureBackgroundIndexes();
      backgroundIndexesChecked = true;
    });
    void indexes.then(() => runJob('code_usage_daily', 'Claude Code daily totals', async () => {
      const { runCodeUsageDaily } = await import('@/lib/pulse/code/usage-daily');
      await runCodeUsageDaily();
    })
      .then(() => runJob('cowork_usage_daily', 'Cowork daily totals', async () => {
        const { runCoworkUsageDaily } = await import('@/lib/pulse/cowork/usage-daily');
        await runCoworkUsageDaily();
      })))
      // Once per hub: spec-driven steps from what was stored before 1.10.0.
      .then(() => (specStepsChecked ? undefined : runJob('spec_steps_backfill', 'Spec-driven steps from stored activity', async () => {
        const { backfillSpecSteps } = await import('@/lib/pulse/code/spec-store');
        await backfillSpecSteps();
        specStepsChecked = true;
      })))
      .finally(() => { codeUsageInFlight = false; });
  }

  // Page figures (lib/kept-figures.ts): every few minutes, rebuild the heavy pages' figures so a
  // visit reads prepared figures instead of waiting for them. The organisation-wide pages are
  // prepared from start-up; the rest from their first visit. STARTED, NOT AWAITED, and builds one
  // view at a time, so it never holds up the jobs after it or floods the database.
  if (!keptRefreshInFlight) {
    const { REFRESH_EVERY_MS } = await import('@/lib/kept-figures');
    if (Date.now() - keptRefreshLastAt >= REFRESH_EVERY_MS) {
      keptRefreshInFlight = true;
      keptRefreshLastAt = Date.now();
      void runJob('kept_figures_refresh', 'Page figures refresh', async () => {
        const { refreshKeptFigures } = await import('@/lib/kept-figures');
        const { registerWarmViews } = await import('@/lib/kept-figures-warm');
        registerWarmViews();
        const r = await refreshKeptFigures();
        // Counts only: keys can name a person, and this text is stored for System health.
        if (r.failed > 0) {
          throw new Error(`${r.failed} of ${r.refreshed + r.failed} page views could not be rebuilt; the last good figures are still shown`);
        }
      }).finally(() => { keptRefreshInFlight = false; });
    }
  }

  // OpenAI sync (ChatGPT and Codex prompts), interval-gated inside the job and
  // a no-op until a key and workspace are saved. A first backfill downloads
  // hundreds of files, paced for OpenAI's rate limit.
  startJob('openai_sync', 'OpenAI sync', async () => {
    const { runOpenAiSyncJob } = await import('@/lib/openai/job');
    const r = await runOpenAiSyncJob();
    if (r.skipped) return JOB_SKIPPED;
    if (r.stats && r.stats.errors.length > 0) throw new Error(`OpenAI sync errors: ${r.stats.errors.join('; ')}`);
  });

  // Analytics ingestion (once per day — check if we've already run today)
  startJob('analytics_ingest', 'Analytics ingest', async () => {
    const lastDate = await getConfigValue('analyticsLastDate');
    const today = new Date().toISOString().split('T')[0];
    if (lastDate && lastDate >= today) return JOB_SKIPPED;
    // No key: nothing to do, not a failure. With a key, a failed day (e.g. a
    // rejected key) used to be collected and ignored — now it fails the run.
    if (!(await getConfigValue('anthropicAnalyticsApiKey'))) return JOB_SKIPPED;
    const result = await ingestAnalyticsSnapshots();
    if (result.errors.length > 0) throw new Error(`Analytics API errors: ${result.errors.join('; ')}`);
  });

  // Retention cleanup (once per day; an hour's wait after a failure). It copies beside the cycle and
  // deletes here, in the first cycle after the copy is done (see `cleanup` above).
  if (cleanup.go) {
    cleanup.deleting = true;
    cleanup.go(true);
    cleanup.go = undefined;
  }
  if (cleanup.deleting) await cleanup.run;
  cleanup.run = startJob('retention_cleanup', 'Retention cleanup', () => runRetentionJob(
    () => new Promise<boolean>(resolve => {
      if (generation === schedulerGeneration) cleanup.go = resolve; else resolve(false);
    }),
  ))?.finally(() => { cleanup.deleting = false; }) ?? cleanup.run;

  // A stop/start pair (the leader election demoting then re-electing this
  // instance) may have happened during the cleanup above. If so, this cycle's
  // generation is stale and a new cycle has already started under the current
  // one: exit now rather than run the rest of these jobs beside it.
  if (generation !== schedulerGeneration) return;

  // OTel user cleanup — soft-deactivate stale users once per day
  await runJob('user_cleanup', 'User cleanup', async () => {
    const lastRun = await getConfigValue('userCleanupLastRun');
    const oneDayAgo = new Date(Date.now() - 86400 * 1000).toISOString();
    if (lastRun && lastRun >= oneDayAgo) return JOB_SKIPPED;
    const result = await runUserCleanup();
    if (result.deactivated > 0) {
      console.log(`[Scheduler] User cleanup: soft-deactivated ${result.deactivated} stale OTel user(s)`);
    }
    await setConfigValue('userCleanupLastRun', new Date().toISOString());
  });

  // Session cleanup (once per day — purge expired sessions from admin_sessions)
  await runJob('session_cleanup', 'Session cleanup', async () => {
    const lastSessionClean = await getConfigValue('sessionCleanupLastRun');
    const oneDayAgo = new Date(Date.now() - 86400 * 1000).toISOString();
    if (lastSessionClean && lastSessionClean >= oneDayAgo) return JOB_SKIPPED;
    const removed = await deleteExpiredSessions();
    if (removed > 0) console.log(`[Scheduler] Session cleanup: removed ${removed} expired session(s)`);
    await setConfigValue('sessionCleanupLastRun', new Date().toISOString());
  });

  // Pulse classifier (every 5 minutes — drains its backlog)
  await runJob('pulse_classifier', 'Pulse classifier', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const lastRun = await getConfigValue('pulseClassifierLastRun');
    if (notDueYet('pulse_classifier', lastRun, 5 * 60_000)) return JOB_SKIPPED;
    console.log('[Scheduler] Running Pulse classifier...');
    const drained = await drainJob(runClassifierJob, {
      budgetMs: CLASSIFIER_DRAIN_BUDGET_MS,
      shouldContinue: () => generation === schedulerGeneration,
    });
    await setConfigValue('pulseClassifierLastRun', new Date().toISOString());
    if (drained.more) moreToDo.add('pulse_classifier');
    // A failed model call (rejected key, outage) is a failed run, not a quiet one.
    if (drained.apiError) throw new Error(`Classifier API call failed: ${drained.apiError}`);
  });

  // Pulse aggregator — hourly
  await runJob('pulse_hourly_aggregation', 'Pulse hourly aggregation', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const lastRun = await getConfigValue('pulseAggregatorLastRun');
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneHourAgo) return JOB_SKIPPED;
    console.log('[Scheduler] Running Pulse hourly aggregation...');
    await runHourlyAggregation();
  });

  // Cowork session-stats aggregation — hourly (cadence-guarded inside the
  // job, mirrors the Use Cases tracker pattern; this was never scheduled
  // before — its only caller was the on-demand /api/pulse/cowork/aggregate
  // route, so cowork_session_stats stayed near-empty on every deployment)
  startJob('cowork_session_aggregation', 'Cowork session-stats aggregation', async () => {
    return runCoworkSessionAggJob({ shouldContinue: () => generation === schedulerGeneration });
  });

  // Session descriptions for the Work Pulse frontier boxes — hourly.
  // STARTED, NOT AWAITED: a first fill can be hundreds of calls,
  // one at a time, and must not hold up the jobs after it. runJob still records
  // the real outcome when the run ends, so a failure shows on System health.
  // Dynamic import: the job calls queueAiCall, which lives in this module.
  if (await claimSessionDescriptionRun()) {
    void runJob('pulse_session_descriptions', 'Cowork session descriptions', async () => {
      const { runSessionDescriptionJob } = await import('@/lib/pulse/session-descriptions');
      const r = await runSessionDescriptionJob();
      if (r.written || r.failed) {
        const why = r.reasons ? Object.entries(r.reasons).map(([k, n]) => `${k} ${n}`).join(', ') : '';
        console.log(`[Scheduler] Session descriptions: ${r.written} written, ${r.failed} not accepted${why ? ` (${why})` : ''}`);
      }
      // Cowork by-hand estimates for Tier 2/3 sessions (self-gated on humanTimeEnabled, the Cowork switch).
      const { runSessionEstimateJob } = await import('@/lib/pulse/session-estimates');
      const e = await runSessionEstimateJob();
      if (e.written || e.refused) console.log(`[Scheduler] Session estimates: ${e.written} written, ${e.refused} not accepted`);
      if (r.apiError) throw new Error(`Session description model call failed: ${r.apiError}`);
      if (e.apiError) throw new Error(`Session estimate model call failed: ${e.apiError}`);
    }).finally(() => { descriptionRunInFlight = false; });
  }

  // Classifier accuracy audit — draw the prior month's sample. Idempotent
  // per period; a daily cadence guard keeps it cheap. The draw only creates the
  // sample; human review + scoring happen in the Audit tab.
  await runJob('classifier_audit_draw', 'Classifier audit draw', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const lastRun = await getConfigValue('pulseAuditLastRun');
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneDayAgo) return JOB_SKIPPED;
    const result = await runAuditDrawJob();
    if (result.drawn) console.log(`[Scheduler] Drew classifier audit sample for ${result.period}`);
    await setConfigValue('pulseAuditLastRun', new Date().toISOString());
  });

  // Developer Pulse aggregator — hourly (deterministic, no classifier)
  await runJob('code_hourly_aggregation', 'Developer Pulse aggregation', async () => {
    if (await getConfigValue('codePulseEnabled') === 'false') return JOB_SKIPPED;
    const lastRun = await getConfigValue('codeAggregatorLastRun');
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneHourAgo) return JOB_SKIPPED;
    console.log('[Scheduler] Running Developer Pulse hourly aggregation...');
    await runCodeHourlyAggregation();
  });

  // Skills used without their name: hourly, take it from the model calls the skill made.
  // STARTED, NOT AWAITED: the first run reads everything stored.
  void startJob('skill_names', 'Skill names', async () => {
    const { fillSkillNames } = await import('@/lib/library/skill-names');
    const r = await fillSkillNames();
    if (!r) return JOB_SKIPPED;
    if (r.named) console.log(`[Scheduler] Skill names: ${r.named} of ${r.looked} found`);
  });

  // Use Cases incremental tracker — cadence-configurable (default hourly)
  await runJob('use_case_tracker', 'Use case tracker', async () => {
    await runUseCaseTrackerJob();
  });

  // Use case session judging: which use cases each finished
  // session is doing. STARTED, NOT AWAITED, like session descriptions: a first
  // fill can be many calls. runJob records the real outcome,
  // so a model failure shows on System health.
  if (await claimUseCaseJudgeRun()) {
    void runJob('use_case_session_judge', 'Use case session judging', async () => {
      const { runUseCaseJudgeJob } = await import('@/lib/usecases/session-judge');
      const r = await runUseCaseJudgeJob({ mayContinue: whileInTime(generation) });
      if (r.more) moreToDo.add('use_case_session_judge');
      if (r.considered) console.log(`[Scheduler] Use case judging: ${r.judged} judged, ${r.matchedSessions} matched, ${r.failedBatches} batch(es) unreadable`);
      if (r.apiError) throw new Error(`Use case judging model call failed: ${r.apiError}`);
      if (r.failedBatches) throw new Error(`Use case judging: ${r.failedBatches} batch(es) came back unreadable or cut off; retried next run`);
    }).finally(() => { judgeRunInFlight = false; });
  }

  // Did the AI's answers work first time (lib/pulse/reply-outcomes.ts) — hourly. STARTED,
  // NOT AWAITED, like session descriptions: a first fill can be many calls.
  if (await claimReplyOutcomeRun()) {
    void runJob('reply_outcomes', 'First-time answer checks', async () => {
      const { runReplyOutcomeJob } = await import('@/lib/pulse/reply-outcomes');
      const r = await runReplyOutcomeJob(undefined, whileInTime(generation));
      if (r.more) moreToDo.add('reply_outcomes');
      if (r.sessions) console.log(`[Scheduler] Reply outcomes: ${r.judged} sessions judged (${r.answers} answers), ${r.failed} not read`);
      if (r.apiError) throw new Error(`Reply outcome model call failed: ${r.apiError}`);
    }).finally(() => { outcomeRunInFlight = false; });
  }

  // Department process mining — scheduled LLM synthesis (cadence-guarded inside the job)
  startJob('process_mining', 'Process mining job', async () => {
    await runProcessMiningJob();
  });

  // FinOps v2 — reconciliation-drift alert (self-guards on chargebackEnabled).
  // Not awaited, as before; its outcome is still recorded. Hourly, not every
  // cycle: each run calls Anthropic's cost API.
  if (Date.now() - financeDriftLastAt >= FINANCE_DRIFT_EVERY_MS) {
    financeDriftLastAt = Date.now();
    void runJob('finance_drift_alert', 'FinOps reconciliation-drift alert', async () => {
      await runFinanceDriftAlert();
    });
  }

  // Developer Pulse session-digest classifier — opt-in judged layer, every 30 min
  // (drains its backlog)
  await runJob('code_classifier', 'Developer Pulse classifier', async () => {
    const codeClassifierEnabled = await getConfigValue('codePulseEnabled') !== 'false'
      && await getConfigValue('codeClassifierEnabled') !== 'false';
    if (!codeClassifierEnabled) return JOB_SKIPPED;
    const lastRun = await getConfigValue('codeClassifierLastRun');
    if (notDueYet('code_classifier', lastRun, 30 * 60_000)) return JOB_SKIPPED;
    console.log('[Scheduler] Running Developer Pulse session classifier...');
    const drained = await drainJob(runCodeClassifierJob, {
      budgetMs: CLASSIFIER_DRAIN_BUDGET_MS,
      shouldContinue: () => generation === schedulerGeneration,
    });
    await setConfigValue('codeClassifierLastRun', new Date().toISOString());
    if (drained.more) moreToDo.add('code_classifier');
    if (drained.apiError) throw new Error(`Classifier API call failed: ${drained.apiError}`);
    // Human time backlog: one batch of classified Tier 2/3
    // sessions from the last 30 days still missing a by-hand estimate — the
    // window the cards show, so a fresh deploy fills in with no script.
    if (await (await import('@/lib/pulse/human-time-flags')).humanTimeOn('code')) {
      const { estimateClassifiedCodeSessions } = await import('@/lib/pulse/code/classifier');
      const est = await estimateClassifiedCodeSessions(new Set(), undefined, { sinceS: Math.floor(Date.now() / 1000) - 30 * 86400 });
      if (est.attempted.length) console.log(`[Scheduler] Code human-time backlog: ${est.written} of ${est.attempted.length} estimated`);
      if (est.apiError) throw new Error(`Code human-time estimate call failed: ${est.apiError}`);
    }
  });

  // Developer Pulse weekly briefing — Sundays at or after 22:00, once per week
  startJob('code_weekly_briefing', 'Code briefing', async () => {
    if (await getConfigValue('codePulseEnabled') === 'false' || !(await getClaudeCredential())) return JOB_SKIPPED;
    const d = new Date();
    if (d.getDay() !== 0 || d.getHours() < 22) return JOB_SKIPPED;
    const lastRun = await getConfigValue('codeBriefingLastRun');
    const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= sixDaysAgo) return JOB_SKIPPED;
    console.log('[Scheduler] Generating weekly Developer Pulse briefing...');
    // Once a week, pass or fail. It used to retry every cycle until midnight
    // after a failure; now runJob records the failure and last week's stays.
    await generateCodeBriefing().finally(() => setConfigValue('codeBriefingLastRun', new Date().toISOString()));
  });

  // GitHub overlay sync — every 12 hours (no-op when no repos are mapped).
  // Off with no token: unauthenticated calls 404 on private repos and
  // recorded a failure every run. JOB_DISABLED also clears the old failures
  // from System health. Sync Now still works without one.
  startJob('github_sync', 'GitHub overlay sync', async () => {
    if (await getConfigValue('codePulseEnabled') === 'false') return JOB_SKIPPED;
    if (!(await getConfigValue('githubToken'))) return JOB_DISABLED;
    const lastRun = await getConfigValue('githubSyncLastRun');
    const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= twelveHoursAgo) return JOB_SKIPPED;
    const result = await runGithubSync();
    if (result.errors.length > 0) throw new Error(`GitHub API errors: ${result.errors.join('; ')}`);
  });

  // Department sync from Microsoft Entra ID — the daily lookup of everyone.
  // Off (and absent from System health) until switched on and the first-run
  // preview applied; then once a day.
  await runJob('department_sync', 'Department sync', async () => {
    if (!(await isDepartmentSyncActive())) return JOB_DISABLED;
    if (!(await departmentSyncDue())) return JOB_SKIPPED;
    await runDepartmentSync('daily');
  });

  // Pulse aggregator — daily (function-level metrics)
  await runJob('pulse_daily_aggregation', 'Pulse daily aggregation', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const lastRun = await getConfigValue('pulseAggregatorDailyLastRun');
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    if (lastRun && lastRun >= oneDayAgo) return JOB_SKIPPED;
    console.log('[Scheduler] Running Pulse daily aggregation...');
    await runDailyAggregation();
  });

  // Pulse weekly briefing — starts Sunday at or after 22:00 server time, once per
  // week, and carries on for as long as it takes: a run a restart cut short
  // picks up where it stopped, for the same week and only the people left.
  startJob('pulse_weekly_briefing', 'Pulse weekly briefing', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const r = await runWeeklyBriefingJob({ shouldContinue: () => generation === schedulerGeneration });
    if (!r) return JOB_SKIPPED;
    if (r.failed > 0) {
      throw new Error(`${r.failed} of ${r.users} weekly briefings failed (${r.rejected} refused by the number check); those people keep last week's briefing`);
    }
  });

  // Pulse CIO briefing — 1st of month, once per month
  startJob('pulse_cio_briefing', 'Pulse CIO briefing', async () => {
    if (await getConfigValue('pulseEnabled') === 'false') return JOB_SKIPPED;
    const now = new Date();
    if (now.getDate() !== 1) return JOB_SKIPPED;
    const lastRun = await getConfigValue('pulseCioBriefingLastRun');
    const thisMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (lastRun && lastRun >= thisMonthStr) return JOB_SKIPPED;
    console.log('[Scheduler] Running Pulse CIO briefing job...');
    // Once a month, pass or fail: a failure is recorded by runJob, not retried every minute.
    await runCioBriefingJob().finally(() => setConfigValue('pulseCioBriefingLastRun', thisMonthStr));
  });

  // Weekly Exec Digest — Monday at or after the configured send hour UTC, once per week
  // (shouldSendDigest/runDigestJob own the day/hour/once-per-week gating and
  // their own logging — mirrors the other briefing jobs' guard structure,
  // just encapsulated in lib/digest/schedule.ts for unit testability.)
  await runJob('weekly_digest', 'Weekly Exec Digest', async () => {
    if ((await runDigestJob())?.skipped) return JOB_SKIPPED;
  });

  // AI anomaly detection (risk scoring), once a day. Until this it ran only
  // when an admin pressed Analyse. STARTED, NOT AWAITED, like the other model
  // side jobs, so a slow model call never holds up the cycle; runJob records
  // the real outcome. Dynamic import: lib/anthropic/ai.ts imports queueAiCall
  // from this module. It skips itself when every risk alert type is off.
  if (await claimAnomalyDetectionRun()) {
    void runJob('anomaly_detection', 'Anomaly detection', async () => {
      const { runAnomalyDetection } = await import('@/lib/anthropic/ai');
      const alerts = await runAnomalyDetection();
      if (alerts.length) console.log(`[Scheduler] Anomaly detection: ${alerts.length} alert(s) raised`);
    }).finally(() => { anomalyRunInFlight = false; });
  }

  // Security checks a stopped or restarted Hub left behind. Nothing waiting is one quick read.
  startJob('alert_checks', 'Security alert checks', async () => {
    // Dynamic import: a check asks Claude through queueAiCall, which lives in this module.
    const { makeAlertChecks } = await import('@/lib/alerts/alert-checks');
    const { failed } = await makeAlertChecks();
    if (failed > 0) throw new Error(`${failed} security alert ${failed === 1 ? 'check' : 'checks'} failed; each is tried up to five times`);
  });

  // System-health alerts — hourly, from job_runs (key rejected, job failing,
  // retention stale). Runs before the Slack sweep so a new alert goes out in
  // the same cycle.
  await runJob('system_health_alerts', 'System health alerts', async () => {
    if (!(await runSystemHealthAlertsJob())) return JOB_SKIPPED;
  });

  // High-Priority Alerts -> Slack and Teams — hourly sweep (self-guards its own cadence + cursor inside)
  await runJob('alerts_slack_sweep', 'Alerts Slack sweep', async () => {
    if ((await runAlertSlackSweepJob())?.skipped) return JOB_SKIPPED;
  });

  // Skills discovery no longer runs on a schedule: no page shows its results since the Work Pulse
  // skills page became the S&C Board, so a weekly model call would cost money for nothing.

  // Schedule next cycle — but only if this cycle's generation is still the
  // current one. A stop/start pair that happened while this cycle was in
  // flight (see the schedulerGeneration comment above) bumped the generation;
  // a cycle that started before that pair must not re-arm the loop.
  if (schedulerRunning && generation === schedulerGeneration) {
    schedulerTimeout = setTimeout(runCycle, intervalMs);
  }
}

/**
 * Exponential backoff utility for API calls with rate limits.
 */
export async function withBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelayMs: number = 1000
): Promise<T> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));

      // Check for rate limit (429) or server error (5xx)
      const isRetryable =
        lastError.message.includes('429') ||
        lastError.message.includes('500') ||
        lastError.message.includes('502') ||
        lastError.message.includes('503');

      if (!isRetryable || attempt === maxRetries) {
        throw lastError;
      }

      const delay = baseDelayMs * Math.pow(2, attempt);
      console.log(`[Backoff] Attempt ${attempt + 1} failed, retrying in ${delay}ms`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }

  throw lastError;
}

/**
 * AI call queue — limit concurrent Claude API calls to 3.
 */
let activeCalls = 0;
const callQueue: Array<() => void> = [];

export async function queueAiCall<T>(fn: () => Promise<T>): Promise<T> {
  if (activeCalls >= 3) {
    await new Promise<void>(resolve => callQueue.push(resolve));
  }

  activeCalls++;
  try {
    return await fn();
  } finally {
    activeCalls--;
    const next = callQueue.shift();
    if (next) next();
  }
}
