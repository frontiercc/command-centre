// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A daily-limit alert says what one person spent: in its title, its explanation and its evidence.
// A person's spend is for admins, managers and that person, but Alerts is open to viewers, and a
// report can be opened by them too. Everyone else is told that someone went over, not the amount.
import { canAccessPulseAdmin, type AdminSessionResult } from '@/lib/auth/admin-auth';
import { ownUserId } from '@/lib/auth/own-user';

const SPEND_ALERT_TYPES: ReadonlySet<string> = new Set(['code_cost_spike', 'codex_cost_spike']);

/** What a caller outside the rule reads in place of the figures. */
export const WITHHELD_SPEND = 'Went over the daily spend limit. The amount is shown only to the person, admins and managers.';

type SpendAlert = { user_id: string | null; alert_type: string; title: string; explanation: string; raw_evidence: string | null };

const isSpendAlert = (a: SpendAlert) =>
  SPEND_ALERT_TYPES.has(a.alert_type) || (a.user_id !== null && !!a.raw_evidence?.includes('"spend_24h"'));

/** The alert without any amount. Other alerts are returned as they are. */
export function withoutSpendAmounts<T extends SpendAlert>(a: T): T {
  if (!isSpendAlert(a)) return a;
  return {
    ...a,
    title: a.alert_type === 'codex_cost_spike' ? 'Codex spend over the daily limit' : 'Claude Code spend over the daily limit',
    explanation: WITHHELD_SPEND,
    raw_evidence: null,
  };
}

/** Takes the amounts out of other people's spend alerts, unless the caller is an admin or a manager. */
export async function applyAlertSpendRule<T extends SpendAlert>(session: AdminSessionResult, alerts: T[]): Promise<T[]> {
  if (canAccessPulseAdmin(session.role) || !alerts.some(isSpendAlert)) return alerts;
  const me = await ownUserId(session);
  return alerts.map(a => (me !== null && a.user_id === me ? a : withoutSpendAmounts(a)));
}
