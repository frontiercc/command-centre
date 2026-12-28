// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, logError } from '@/lib/api/errors';
import { runRetentionCleanup } from '@/lib/retention/cleanup';
import { CleanupNotRunError } from '@/lib/retention/lock';
import { requireAdmin } from '@/lib/auth/admin-auth';
import { logAccess } from '@/lib/audit/log';

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin) {
    return NextResponse.json({ error: 'Forbidden: admin role required' }, { status: 403 });
  }
  const log = (outcome: 'success' | 'failure', detail: string) => logAccess({ actorId: admin.userId!, actorEmail: admin.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'retention', action: 'DELETE', outcome, detail });
  try {
    const result = await runRetentionCleanup();
    await log(result.archive_error ? 'failure' : 'success', result.archive_error ? 'archive failed, nothing deleted'
      : `mode=${result.mode} ${Object.entries(result).filter(([k]) => k.endsWith('_rows_affected')).map(([k, v]) => `${k.replace('_rows_affected', '')}=${v}`).join(' ')}`);

    // The archive step's error text stays in the server log.
    if (result.archive_error) logError('Retention API archive', result.archive_error);
    const safe = result.archive_error ? { ...result, archive_error: 'Archive step failed; cleanup did not run. Details are in the server log.' } : result;
    return NextResponse.json(safe);
  } catch (err) {
    if (err instanceof CleanupNotRunError) return NextResponse.json({ error: 'A clean-up is already running.', running: true }, { status: 409 });
    await log('failure', 'clean-up failed');
    return errorResponse('Retention API', err);
  }
}
