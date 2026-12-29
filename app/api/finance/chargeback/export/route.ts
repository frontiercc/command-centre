// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { NextRequest, NextResponse } from 'next/server';
import { csvCell } from '@/lib/csv';
import { getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessPulseAdmin } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { logAccess } from '@/lib/audit/log';
import { buildChargeback } from '@/lib/finance/chargeback';
import { errorResponse } from '@/lib/api/errors';
import { UNMATCHED_LABEL, UNMATCHED_USER_ID } from '@/lib/finance/unmatched';
import { currentPeriod, monthEnded } from '@/lib/finance/period';

export const dynamic = 'force-dynamic';

function rowToCSV(cols: unknown[]): string {
  return cols.map(csvCell).join(',');
}

const money = (n: number) => n.toFixed(2);

export async function GET(request: NextRequest) {
  if ((await getAllConfig()).chargebackEnabled !== true) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['finops.overview']) || !canAccessPulseAdmin(session.role))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const period = request.nextUrl.searchParams.get('period') || currentPeriod(Math.floor(Date.now() / 1000));
  if (!/^\d{4}-\d{2}$/.test(period)) {
    return NextResponse.json({ error: 'Invalid period (expected YYYY-MM)' }, { status: 400 });
  }

  const audit = (outcome: 'success' | 'failure') => logAccess({
    actorId: session.userId!,
    actorEmail: session.email!,
    actorIp: request.headers.get('x-forwarded-for') || undefined,
    resource: 'finance/chargeback',
    action: 'EXPORT',
    outcome,
  });
  // It throws when any product cannot be read: a CSV is the whole month or nothing.
  let report: Awaited<ReturnType<typeof buildChargeback>>;
  try {
    report = await buildChargeback(period);
  } catch (err) {
    await audit('failure');
    return errorResponse('api/finance/chargeback/export', err, { status: 503, message: "Some of this month's spend could not be read, so there is nothing to export. Try again." });
  }
  await audit('success');

  // With OpenAI connected the columns name each product and add ChatGPT and
  // Codex (priced at OpenAI's USD token rates); otherwise unchanged.
  const openai = report.vendors !== undefined;
  const lines: string[] = [];
  // On every row, so a pasted extract still says what it is. After the figures: the columns before keep their places.
  const monthStatus = report.status === 'closed' ? 'Closed'
    : monthEnded(period, Math.floor(Date.now() / 1000)) ? 'Open' : 'Open, month not finished';
  // Claude Code, ChatGPT and Codex are priced from their tokens; only Cowork's cost is as reported.
  const estimated = (code: number, chatgpt: number, codex: number) => (code + chatgpt + codex > 0 ? 'Yes' : 'No');
  lines.push(rowToCSV(openai
    ? ['Cost Centre', 'User', 'Claude Code USD', 'Claude Cowork USD', 'ChatGPT USD', 'Codex USD', 'Total USD', 'GL Code', 'Month status', 'Includes estimated spend']
    : ['Cost Centre', 'User', 'Code USD', 'Cowork USD', 'Total USD', 'GL Code', 'Month status', 'Includes estimated spend']));

  let totalCode = 0;
  let totalCowork = 0;
  let totalChatgpt = 0;
  let totalCodex = 0;
  const row = (centre: string, code: string | null | undefined, user: (typeof report.unallocated.users)[number]) => {
    totalCode += user.codeUsd;
    totalCowork += user.coworkUsd;
    totalChatgpt += user.chatgptUsd ?? 0;
    totalCodex += user.codexUsd ?? 0;
    const name = user.userId === UNMATCHED_USER_ID ? UNMATCHED_LABEL : user.displayName;
    // Nothing they used had a price: blank, never a measured 0.00.
    const usd = (n: number) => (user.unpricedOnly ? '' : money(n));
    const tail = [code ?? '', monthStatus, estimated(user.codeUsd, user.chatgptUsd ?? 0, user.codexUsd ?? 0)];
    lines.push(rowToCSV(openai
      ? [centre, name, usd(user.codeUsd), usd(user.coworkUsd), usd(user.chatgptUsd ?? 0), usd(user.codexUsd ?? 0), usd(user.totalUsd), ...tail]
      : [centre, name, usd(user.codeUsd), usd(user.coworkUsd), usd(user.totalUsd), ...tail]));
  };

  for (const centre of report.costCentres) {
    for (const user of centre.users) row(centre.name, centre.code, user);
  }
  for (const user of report.unallocated.users) row('Unallocated', null, user);

  const totalTail = ['', monthStatus, estimated(totalCode, totalChatgpt, totalCodex)];
  lines.push(rowToCSV(openai
    ? ['TOTAL', '', money(totalCode), money(totalCowork), money(totalChatgpt), money(totalCodex), money(report.grandTotalUsd), ...totalTail]
    : ['TOTAL', '', money(totalCode), money(totalCowork), money(report.grandTotalUsd), ...totalTail]));

  const csv = lines.join('\n');
  const filename = `chargeback-${period}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
    },
  });
}
