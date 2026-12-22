// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A window's telemetry, skill and Codex figures for a scope. A person's come from one read of
// everybody's, kept for the run: asked person by person, a big hub spent an hour's run asking.
import { codexSpend, codexSpendByPerson, codexTotals, type CodexSpend } from '@/lib/openai/spend';
import type { ModelRates } from '@/lib/pulse/code/rates';
import {
  EMPTY_OTEL_AGG, otelMetricsByPerson, otelMetricsForUsers, skillLeverageByPerson, skillLeverageForUsers, type OtelMetricAgg,
} from '@/lib/pulse/code/aggregator/scope-metrics';
import type { TypedClient } from '@/lib/pulse/code/aggregator/shared';

function oncePerWindow<T>(read: (start: number, end?: number) => Promise<Map<string, T>>) {
  const kept = new Map<string, Promise<Map<string, T>>>();
  return async (person: string, start: number, end?: number): Promise<T | undefined> => {
    const key = `${start}:${end ?? ''}`;
    if (!kept.has(key)) kept.set(key, read(start, end));
    return (await kept.get(key)!).get(person);
  };
}

export function windowFigures(client: TypedClient, rates: ModelRates) {
  const otel = oncePerWindow(otelMetricsByPerson);
  const skill = oncePerWindow((start, end) => skillLeverageByPerson(client, start, end));
  const codex = oncePerWindow((start, end) => codexSpendByPerson({ since: start, until: end }, rates));
  return {
    otel: async (scope: string, ids: string[], start: number, end?: number): Promise<OtelMetricAgg> =>
      scope === 'user' ? await otel(ids[0], start, end) ?? { ...EMPTY_OTEL_AGG } : otelMetricsForUsers(ids, start, end),
    skill: async (scope: string, ids: string[], start: number, end?: number): Promise<number | null> =>
      scope === 'user' ? await skill(ids[0], start, end) ?? null : skillLeverageForUsers(client, ids, start, end),
    codex: async (scope: string, ids: string[] | undefined, start: number, end?: number): Promise<CodexSpend> =>
      scope === 'user' && ids ? await codex(ids[0], start, end) ?? codexTotals([], rates) : codexSpend({ since: start, until: end, userIds: ids }, rates),
  };
}
