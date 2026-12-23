// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A grader that runs out of time with work left is due again in the very next
// cycle; one that finished waits for its usual interval. So a backlog clears
// quickly, and no other job waits more than one run.
//
// Same harness as test/scheduler-restart-generation.test.ts: every job module
// the scheduler imports is an inert stub and one cycle runs.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const configStore: Record<string, string> = {};
vi.mock('@/lib/config', () => ({
  getConfigValue: vi.fn((key: string) => (key === 'ingestIntervalSeconds' ? '1' : (configStore[key] ?? ''))),
  setConfigValue: vi.fn((key: string, value: string) => { configStore[key] = value; return Promise.resolve(); }),
}));

const drained = { passes: 1, classified: 1, failed: 0, more: false };
vi.mock('@/lib/pulse/drain', () => ({ drainJob: vi.fn(async () => drained) }));
const judgeRun = { considered: 0, judged: 0, matchedSessions: 0, failedBatches: 0, more: false };
vi.mock('@/lib/usecases/session-judge', () => ({ runUseCaseJudgeJob: vi.fn(async () => judgeRun) }));
const outcomeRun = { sessions: 0, judged: 0, failed: 0, answers: 0, more: false };
vi.mock('@/lib/pulse/reply-outcomes', () => ({ runReplyOutcomeJob: vi.fn(async () => outcomeRun) }));
vi.mock('@/lib/compliance/job', () => ({ runComplianceSyncJob: vi.fn().mockResolvedValue({ skipped: true }) }));

// Outcome recording (lib/ingestion/job-runs.ts) adds a database write after
// each job, which would shift this test's carefully sequenced microtasks; it is
// covered by test/job-runs-pg.test.ts. Here runJob is a plain pass-through.
vi.mock('@/lib/ingestion/job-runs', () => ({
  JOB_SKIPPED: Symbol.for('job-skipped'),
  JOB_DISABLED: Symbol.for('job-disabled'),
  runJob: async (_name: string, _label: string, fn: () => Promise<unknown>) => { try { await fn(); } catch { /* recorded elsewhere */ } },
}));

// ── Every other job module: inert stubs ──
vi.mock('@/lib/anthropic/analytics', () => ({ ingestAnalyticsSnapshots: vi.fn().mockResolvedValue({ snapshotsUpserted: 0, errors: [] }) }));
vi.mock('@/lib/retention/cleanup', () => ({ runRetentionCleanup: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/db/admin-queries', () => ({ deleteExpiredSessions: vi.fn().mockResolvedValue(0) }));
vi.mock('@/lib/pulse/classifier', () => ({ runClassifierJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/audit/cycle', () => ({ runAuditDrawJob: vi.fn().mockResolvedValue({ drawn: false, period: '' }) }));
vi.mock('@/lib/pulse/aggregator', () => ({
  runHourlyAggregation: vi.fn().mockResolvedValue(undefined),
  runDailyAggregation: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/pulse/cowork/session-aggregator', () => ({ runCoworkSessionAggJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/session-descriptions', () => ({ runSessionDescriptionJob: vi.fn().mockResolvedValue({ written: 0, failed: 0, skipped: false }) }));
vi.mock('@/lib/pulse/code/aggregator', () => ({ runCodeHourlyAggregation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/code/classifier', () => ({ runCodeClassifierJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/code/github-sync', () => ({ runGithubSync: vi.fn().mockResolvedValue({ synced: 0, failed: 0, errors: [] }) }));
vi.mock('@/lib/alerts/system-health-alerts', () => ({ runSystemHealthAlertsJob: vi.fn().mockResolvedValue(false) }));
vi.mock('@/lib/pulse/code/briefing', () => ({ generateCodeBriefing: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/briefings/weekly', () => ({ runWeeklyBriefingJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/pulse/briefings/cio', () => ({ runCioBriefingJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/jobs/user-cleanup', () => ({ runUserCleanup: vi.fn().mockResolvedValue({ deactivated: 0 }) }));
vi.mock('@/lib/digest/schedule', () => ({ runDigestJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/usecases/tracker', () => ({ runUseCaseTrackerJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/usecases/process-mining', () => ({ runProcessMiningJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/alerts/finance-alerts', () => ({ runFinanceDriftAlert: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/alerts/slack-sweep', () => ({ runAlertSlackSweepJob: vi.fn().mockResolvedValue(undefined) }));

import { startScheduler, stopScheduler } from '@/lib/ingestion/scheduler';
import { drainJob } from '@/lib/pulse/drain';
import { runReplyOutcomeJob } from '@/lib/pulse/reply-outcomes';
import { runUseCaseJudgeJob } from '@/lib/usecases/session-judge';

/** One cycle, then another straight after it. */
async function runTwoCycles(): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  for (let cycle = 0; cycle < 2; cycle++) {
    startScheduler();
    for (let i = 0; i < 5000; i++) await Promise.resolve();
    await vi.dynamicImportSettled();
    for (let i = 0; i < 5000; i++) await Promise.resolve();
    stopScheduler();
  }
}

describe('a backlog of work to grade', () => {
  beforeEach(() => {
    for (const key of Object.keys(configStore)) delete configStore[key];
    Object.assign(configStore, { useCasesEnabled: 'true' });
    vi.clearAllMocks();
  });
  afterEach(() => { stopScheduler(); vi.useRealTimers(); });

  it.each([[false, 1], [true, 2]])('work left: %s', async (left, runs) => {
    drained.more = left;
    judgeRun.more = left;
    outcomeRun.more = left;
    await runTwoCycles();
    expect(drainJob).toHaveBeenCalledTimes(2 * runs); // both graders
    expect(runUseCaseJudgeJob).toHaveBeenCalledTimes(runs);
    expect(runReplyOutcomeJob).toHaveBeenCalledTimes(runs);
    // Admins still see when each last ran.
    for (const key of ['pulseClassifierLastRun', 'codeClassifierLastRun', 'useCaseJudgeLastRun', 'replyOutcomesLastRun']) expect(configStore[key], key).toMatch(/^\d{4}-/);
  });
});
