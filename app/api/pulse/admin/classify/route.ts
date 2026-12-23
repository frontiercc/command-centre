// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Follows the
// standard pattern: getTypedClient() + rawGet()
// for the NOT-IN-subquery queue-depth read (mirrors lib/pulse/
// classifier.ts's own candidate-set query + app/api/pulse/admin/health/
// route.ts). The COUNT aggregate is Number()-coerced (Postgres returns bigint and numeric as strings).
import { NextRequest, NextResponse } from 'next/server';
import { sql } from 'drizzle-orm';
import { getAdminSession } from '@/lib/auth/admin-auth';
import { rawGet } from '@/lib/db/raw';
import { getTypedClient } from '@/lib/db/client';
import { runClassifierJob } from '@/lib/pulse/classifier';
import { drainJob, RUN_NOW_BUDGET_MS } from '@/lib/pulse/drain';
import { getConfigValue } from '@/lib/config';
import { isWorkPulseSurface, classifiableSource, classifyChatgptOn, awaitsGrade } from '@/lib/pulse/work-surfaces';

export const dynamic = 'force-dynamic';

async function getQueueDepth(): Promise<number> {
  const client = await getTypedClient();
  // Match runClassifierJob's candidate set (message_type = 'cowork_user_message').
  // Counting all cowork messages left non-user rows permanently "queued".
  const row = await rawGet<{ cnt: number | string }>(client, sql`
     SELECT COUNT(*) as cnt FROM cowork_messages
     WHERE ${isWorkPulseSurface(sql`surface`)}
       AND message_type = 'cowork_user_message'
       AND ${classifiableSource(sql`source`, await classifyChatgptOn())}
       AND ${awaitsGrade(sql`cowork_messages.id`)}
  `);
  return Number(row?.cnt ?? 0);
}

// POST /api/pulse/admin/classify — grade what is waiting now, for up to RUN_NOW_BUDGET_MS
export async function POST(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated || session.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const pulseEnabled = (await getConfigValue('pulseEnabled')) === 'true';
  if (!pulseEnabled) {
    return NextResponse.json({ error: 'Pulse is not enabled' }, { status: 400 });
  }

  const before = await getQueueDepth();
  if (before === 0) {
    return NextResponse.json({ ok: true, classified: 0, remaining: 0, message: 'Nothing to classify.' });
  }

  // drainJob's own classified count (not a queue-depth delta): a batch
  // whose rows merely exhaust their attempts without succeeding shrinks the
  // queue but must not be reported as "classified", so the count comes from
  // the job's own per-row result.
  const result = await drainJob(runClassifierJob, { budgetMs: RUN_NOW_BUDGET_MS });
  const after = await getQueueDepth();

  return NextResponse.json({
    ok: true,
    classified: result.classified,
    remaining: after,
    message: result.classified === 0
      ? `Nothing classified this run (${result.failed} failed). ${after} still queued.`
      : after === 0
        ? `All ${result.classified} message(s) classified.`
        : `Classified ${result.classified} message(s). ${after} still queued. The scheduler will continue.`,
  });
}
