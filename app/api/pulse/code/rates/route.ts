// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Async Drizzle on Postgres. Follows the
// standard pattern: getTypedClient() + schema.<table>. No
// aggregates here (plain DISTINCT read), so no Number()-coercion is needed.
import { codeUsageIn, OPEN_END, readCodeUsage } from '@/lib/pulse/code/usage-daily';
import { NextRequest, NextResponse } from 'next/server';
import { and, eq, ne, sql } from 'drizzle-orm';
import { getAdminSession } from '@/lib/auth/admin-auth';
import { logAccess } from '@/lib/audit/log';
import { grantPage } from '@/lib/auth/nav-access';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { setConfigValue } from '@/lib/config';
import { getCodeModelRates, getStoredModelRates, DEFAULT_RATES, isEstimatedPricing, type ModelRate, type ModelRates } from '@/lib/pulse/code/rates';
import { isZeroRate, ownRates, zeroRateMessage } from '@/lib/pulse/code/rate-rows';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if ((!grantPage(session, ['code.overview', 'admin.code']) || !['admin', 'manager'].includes(session.role ?? ''))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const rates = await getCodeModelRates();

  // Models seen in telemetry with no rate entry — surfaced as "unpriced"
  const client = await getTypedClient();
  // Every Claude Code model seen, from the daily totals (lib/pulse/code/usage-daily.ts).
  const now = Math.floor(Date.now() / 1000);
  const seenModels = await readCodeUsage<{ model: string | null }>(sql`
    SELECT DISTINCT model FROM (${codeUsageIn(0, OPEN_END, { nowS: now })}) u WHERE model <> ''`);
  // Codex models (OpenAI Compliance API) are priced from this same table.
  const codexModels = await client
    .selectDistinct({ model: schema.codexTurns.model })
    .from(schema.codexTurns)
    .where(ne(schema.codexTurns.model, ''));
  seenModels.push(...codexModels.filter(m => !seenModels.some(s => s.model === m.model)));
  // ChatGPT models from OpenAI's cost records, priced from this table as well.
  const chatgptModels = await client
    .selectDistinct({ model: schema.openaiCosts.model })
    .from(schema.openaiCosts)
    .where(and(eq(schema.openaiCosts.product, 'chatgpt'), ne(schema.openaiCosts.model, '')));
  seenModels.push(...chatgptModels.filter(m => !seenModels.some(s => s.model === m.model)));
  // Same rule as health.ts: a provider id priced via the normalised fallback is estimated, not unpriced.
  const unpricedModels = seenModels.map(m => m.model).filter((m): m is string => !!m && !rates[m] && !isEstimatedPricing(m, rates));

  // stored: the models this hub has its own price for, which a new built-in price never reaches.
  return NextResponse.json({ rates, defaults: DEFAULT_RATES, stored: Object.keys(await getStoredModelRates()), unpricedModels });
}

function isValidRate(value: unknown): value is ModelRate {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (['in', 'out', 'cacheWrite', 'cacheRead'] as const).every(
    k => typeof r[k] === 'number' && isFinite(r[k] as number) && (r[k] as number) >= 0
  );
}

export async function PUT(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (session.role !== 'admin') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const rates = (body as { rates?: unknown })?.rates;
  if (typeof rates !== 'object' || rates === null || Array.isArray(rates)) {
    return NextResponse.json({ error: 'Expected { rates: { "<model-id>": { in, out, cacheWrite, cacheRead } } }' }, { status: 400 });
  }

  for (const [model, rate] of Object.entries(rates as Record<string, unknown>)) {
    if (!isValidRate(rate)) {
      return NextResponse.json(
        { error: `Invalid rate for "${model}": each entry needs numeric in, out, cacheWrite, cacheRead ($/MTok, >= 0)` },
        { status: 400 }
      );
    }
    if (isZeroRate(rate)) return NextResponse.json({ error: zeroRateMessage(model) }, { status: 400 });
  }

  // Only what differs from the built-in price is stored, so a later built-in price still reaches the rest.
  await setConfigValue('codeModelRates', JSON.stringify(ownRates(rates as ModelRates, DEFAULT_RATES)));
  await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'config', action: 'WRITE', outcome: 'success', detail: 'keys=codeModelRates' });
  return NextResponse.json({ ok: true, rates: await getCodeModelRates() });
}
