// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Data protection: export or delete everything held about one person.
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { getTypedClient } from '../client';
import { schema } from '../schema';
import { jsonToText } from '../json';
import { withTx } from '../with-tx';
import { savepointEach } from '../savepoint';
import type { User } from './users';
import type { CoworkMessage } from './cowork';
import type { OtelEvent, ComplianceEvent } from './events';
import type { AnalyticsSnapshot } from './snapshots';
import type { Alert } from './alerts';
import { rowsAffected } from './shared';
import { clearSharedFigures } from '@/lib/shared-figures';
import { ERASURE_ALERT_TITLE, erasureAlertText, eraseFromFinishedRecords } from '@/lib/privacy/erased-records';

// ─── GDPR & Data Governance ──────────────────────────────────────────────

/**
 * Export all data for a user (GDPR right of access).
 */
export async function exportUserData(userId: string): Promise<{
  export_date: string;
  user: User;
  cowork_messages: CoworkMessage[];
  chat_reply_metadata: (typeof schema.chatAssistantMeta.$inferSelect)[];
  otel_events: OtelEvent[];
  compliance_events: ComplianceEvent[];
  analytics_snapshots: AnalyticsSnapshot[];
  alerts: Alert[];
  /** ChatGPT and Codex (OpenAI's Compliance API): reply model and time, conversation times, Codex turns and actions, hourly costs. Never reply text. */
  openai: {
    chatgpt_replies: (typeof schema.openaiReplies.$inferSelect)[];
    chatgpt_conversation_times: (typeof schema.chatgptSessionTime.$inferSelect)[];
    codex_turns: (typeof schema.codexTurns.$inferSelect)[];
    codex_actions: (typeof schema.codexActions.$inferSelect)[];
    hourly_costs: (typeof schema.openaiCosts.$inferSelect)[];
  };
  /** What AI agents ran for the person, masked (Audit Log, Agent actions). */
  agent_actions: (typeof schema.agentActions.$inferSelect)[];
  code_spec_steps: (typeof schema.codeSpecSteps.$inferSelect)[];
  /** Which use cases the person's sessions were judged to be, with Claude's reason, and the weekly matches. */
  use_cases: {
    judged_sessions: (typeof schema.useCaseSessionJudgements.$inferSelect)[];
    matched_sessions: (typeof schema.useCaseWeekMatches.$inferSelect)[];
  };
} | null> {
  const db = await getTypedClient();
  const u = schema.users;

  const userRows = await db.select().from(u).where(eq(u.id, userId)).limit(1);
  const user = userRows[0] as User | undefined;
  if (!user) return null;

  const cm = schema.coworkMessages;
  const oe = schema.otelEvents;
  const ce = schema.complianceEvents;
  const asnap = schema.analyticsSnapshots;
  const al = schema.alerts;
  const cam = schema.chatAssistantMeta;

  // Claude Chat prompts are in cowork_messages (surface 'chat'); this is the
  // metadata kept for Claude's replies (never the reply text).
  const chatReplyMeta = await db.select().from(cam).where(eq(cam.user_id, userId)).orderBy(desc(cam.occurred_at));
  const [coworkMessages, otelEvents, complianceEvents, analyticsSnapshots, alerts] = await Promise.all([
    db.select().from(cm).where(eq(cm.user_id, userId)).orderBy(desc(cm.occurred_at)),
    db.select().from(oe).where(eq(oe.user_id, userId)).orderBy(desc(oe.occurred_at)),
    db.select().from(ce).where(eq(ce.user_id, userId)).orderBy(desc(ce.occurred_at)),
    db.select().from(asnap).where(eq(asnap.user_id, userId)).orderBy(desc(asnap.snapshot_date)),
    db.select().from(al).where(eq(al.user_id, userId)).orderBy(desc(al.generated_at)),
  ]);
  const specStepRows = await db.select().from(schema.codeSpecSteps).where(eq(schema.codeSpecSteps.user_id, userId)).orderBy(desc(schema.codeSpecSteps.last_at));
  const agentActionRows = await db.select().from(schema.agentActions).where(eq(schema.agentActions.user_id, userId)).orderBy(desc(schema.agentActions.occurred_at));
  const ucj = schema.useCaseSessionJudgements;
  const ucm = schema.useCaseWeekMatches;
  const judgedSessions = await db.select().from(ucj).where(eq(ucj.user_id, userId)).orderBy(desc(ucj.last_event_at));
  const matchedSessions = await db.select().from(ucm).where(eq(ucm.user_id, userId)).orderBy(desc(ucm.week_start));
  // The person's ChatGPT and Codex records beyond their prompts (which are in cowork_messages).
  const [gptReplies, gptTimes, cxTurns, cxActions, oaCosts] = await Promise.all([
    db.select().from(schema.openaiReplies).where(eq(schema.openaiReplies.user_id, userId)).orderBy(desc(schema.openaiReplies.occurred_at)),
    db.select().from(schema.chatgptSessionTime).where(eq(schema.chatgptSessionTime.user_id, userId)).orderBy(desc(schema.chatgptSessionTime.first_at)),
    db.select().from(schema.codexTurns).where(eq(schema.codexTurns.user_id, userId)).orderBy(desc(schema.codexTurns.started_at)),
    db.select().from(schema.codexActions).where(eq(schema.codexActions.user_id, userId)).orderBy(desc(schema.codexActions.occurred_at)),
    db.select().from(schema.openaiCosts).where(eq(schema.openaiCosts.user_id, userId)).orderBy(desc(schema.openaiCosts.hour_start)),
  ]);

  return {
    export_date: new Date().toISOString(),
    user,
    // Policy A: every jsonb column normalised to a JSON string, matching the app's pre-existing `string | null` contract for
    // these fields (getCoworkMessages/getRecentComplianceEvents/getAlerts).
    cowork_messages: coworkMessages.map((r) => ({ ...r, token_usage: jsonToText(r.token_usage) })) as CoworkMessage[],
    chat_reply_metadata: chatReplyMeta,
    otel_events: otelEvents.map((r) => ({
      ...r,
      tool_input: jsonToText(r.tool_input),
      token_usage: jsonToText(r.token_usage),
      file_paths: jsonToText(r.file_paths),
    })) as OtelEvent[],
    compliance_events: complianceEvents.map((r) => ({ ...r, metadata: jsonToText(r.metadata) })) as ComplianceEvent[],
    analytics_snapshots: analyticsSnapshots as AnalyticsSnapshot[],
    alerts: alerts.map((r) => ({ ...r, raw_evidence: jsonToText(r.raw_evidence) })) as Alert[],
    openai: { chatgpt_replies: gptReplies, chatgpt_conversation_times: gptTimes, codex_turns: cxTurns, codex_actions: cxActions, hourly_costs: oaCosts },
    agent_actions: agentActionRows,
    code_spec_steps: specStepRows,
    use_cases: { judged_sessions: judgedSessions, matched_sessions: matchedSessions },
  };
}

/**
 * Delete all data for a user (GDPR right to erasure).
 * Wrapped in a transaction — all-or-nothing.
 * Returns counts of deleted rows per table.
 */
export async function deleteUserData(userId: string): Promise<{
  cowork_messages: number;
  cowork_sessions: number;
  otel_events: number;
  compliance_events: number;
  analytics_snapshots: number;
  alerts: number;
} | null> {
  const client = await getTypedClient();
  const u = schema.users;

  // Check user exists, and note every name and email they are known by before
  // deletion wipes them: closed months and saved reports are cleared by name.
  const userRows = await client.select({ id: u.id, display_name: u.display_name, email: u.email }).from(u).where(eq(u.id, userId)).limit(1);
  if (userRows.length === 0) return null;
  const au = schema.adminUsers;
  const accounts = await client.select({ display_name: au.display_name, email: au.email }).from(au)
    .where(userRows[0].email ? or(eq(au.linked_cowork_user_id, userId), eq(au.email, userRows[0].email)) : eq(au.linked_cowork_user_id, userId));
  const known = [userRows[0], ...accounts];
  const distinct = (values: (string | null)[]) => [...new Set(values.map(v => v?.trim()).filter((v): v is string => !!v))];
  const person = {
    userId,
    names: distinct(known.map(k => k.display_name)).filter(n => !n.includes('@')),
    emails: distinct(known.flatMap(k => [k.email, k.display_name?.includes('@') ? k.display_name : null])),
  };

  const counts = { cowork_messages: 0, cowork_sessions: 0, otel_events: 0, compliance_events: 0, analytics_snapshots: 0, alerts: 0 };

  // SAVEPOINT ISOLATION on Postgres (compliance-critical). The ~9 DELETEs/UPDATEs below tolerate a
  // per-statement failure without aborting the whole erasure. On Postgres the
  // FIRST error would otherwise poison the whole transaction and every LATER delete would
  // be skipped — a GDPR right-to-erasure hazard: rows the user believes were
  // deleted would survive. `savepointEach` gives each tolerated statement its
  // own SAVEPOINT on Postgres (a throw rolls back only that savepoint, prior
  // rows + the outer transaction stay intact) (see lib/db/savepoint.ts +
  // test/tx-savepoint-semantics.test.ts — proven there,
  // exercised here).
  //
  // GDPR: tolerance is now BOUNDED. Previously both
  // savepointEach() results were discarded — an op that failed (e.g. a typo'd
  // WHERE clause, a future migration dropping a column) would silently commit
  // the transaction anyway, so deleteUserData's caller (and its docstring's
  // all-or-nothing contract) had no way to know the erasure was partial. Every
  // table these ops touch exists in the real migrations and every test
  // fixture that calls this function (verified — see test/queries-cowork-
  // chat-gdpr-pg.test.ts's fixture DDL list), so the tolerance was never load-
  // bearing for a missing/optional table; it existed only for the Postgres-
  // abort-poisons-the-whole-tx hazard described above. We keep savepointEach
  // (still required so one op's failure doesn't hide a LATER op's success on
  // Postgres) but now inspect both results and throw if either reports any
  // error, aborting the whole outer transaction — no partial erasure can
  // commit silently.
  await withTx(client, async (tx) => {
    // Create audit alert BEFORE deletion (user_id = null so it survives).
    const alertId = crypto.randomUUID();
    const nowS = Math.floor(Date.now() / 1000);
    await tx.insert(schema.alerts).values({
      id: alertId,
      user_id: null,
      alert_type: 'policy',
      severity: 'medium',
      title: ERASURE_ALERT_TITLE,
      // The identifier only: the access audit log holds who was erased, and by whom.
      explanation: erasureAlertText(userId, new Date().toISOString()),
      status: 'open',
      generated_at: nowS,
    });

    // Closed FinOps months and saved reports are finished text: the person
    // becomes "Erased person" there and every amount stays as it was.
    await eraseFromFinishedRecords(tx, person);

    // Deletion order matters: child tables must be cleared before their
    // parents. cowork_messages is a parent of pulse_classifications,
    // pulse_events, pulse_skill_runs — those MUST go first or the
    // cowork_messages delete fails (Postgres enforces FKs strictly).

    // 1+2. Deepest children of cowork_messages, then other Pulse tables that
    // reference users directly — all tolerated (savepointEach), preserving
    // the original try/catch's error tolerance per statement.
    type Op = (h: typeof tx) => Promise<void>;
    const preOps: Op[] = [
      async (h) => { await h.delete(schema.alertChecks).where(eq(schema.alertChecks.user_id, userId)); },
      async (h) => { await h.delete(schema.pulseSkillRuns).where(eq(schema.pulseSkillRuns.user_id, userId)); },
      async (h) => { await h.delete(schema.pulseClassifications).where(eq(schema.pulseClassifications.user_id, userId)); },
      async (h) => { await h.delete(schema.pulseEvents).where(eq(schema.pulseEvents.user_id, userId)); },
      async (h) => { await h.update(schema.pulseSkills).set({ author_user_id: null }).where(eq(schema.pulseSkills.author_user_id, userId)); },
      async (h) => { await h.delete(schema.pulseTeamAssessments).where(eq(schema.pulseTeamAssessments.assessed_by, userId)); },
      async (h) => { await h.delete(schema.pulseBaselines).where(eq(schema.pulseBaselines.set_by, userId)); },
      async (h) => { await h.delete(schema.pulseMetrics).where(and(eq(schema.pulseMetrics.scope_type, 'user'), eq(schema.pulseMetrics.scope_id, userId))); },
      async (h) => { await h.delete(schema.pulseMetricsVendor).where(and(eq(schema.pulseMetricsVendor.scope_type, 'user'), eq(schema.pulseMetricsVendor.scope_id, userId))); },
      // Blocker-class NO ACTION FKs: these must go
      // before the users row or the whole erasure fails on the constraint.
      // NOTE: these load-bearing deletes are tolerated (savepointEach) by
      // function convention; if one fails, the core cowork_sessions/users
      // deletes throw on the same constraint and the whole tx aborts — no
      // partial erasure is possible.
      async (h) => { await h.delete(schema.coworkSessionStats).where(eq(schema.coworkSessionStats.user_id, userId)); },
      async (h) => { await h.delete(schema.coworkSessionDescriptions).where(eq(schema.coworkSessionDescriptions.user_id, userId)); },
      async (h) => { await h.delete(schema.useCaseSessionJudgements).where(eq(schema.useCaseSessionJudgements.user_id, userId)); },
      async (h) => { await h.delete(schema.replyOutcomeSessions).where(eq(schema.replyOutcomeSessions.user_id, userId)); },
      async (h) => { await h.delete(schema.chatAssistantMeta).where(eq(schema.chatAssistantMeta.user_id, userId)); },
      // github_unmatched_authors is identity-keyed, not user-keyed, and
      // self-rewrites every sync — deliberately not touched here.
      async (h) => { await h.delete(schema.githubUserRepoStats).where(eq(schema.githubUserRepoStats.user_id, userId)); },
      async (h) => { await h.delete(schema.githubIdentityMap).where(eq(schema.githubIdentityMap.user_id, userId)); },
      // Code-surface personal data. Classifications
      // before session stats (same-session children), then the raw tables.
      async (h) => { await h.delete(schema.codeSessionClassifications).where(eq(schema.codeSessionClassifications.user_id, userId)); },
      async (h) => { await h.delete(schema.codeSessionStats).where(eq(schema.codeSessionStats.user_id, userId)); },
      async (h) => { await h.delete(schema.codeAssistantMeta).where(eq(schema.codeAssistantMeta.user_id, userId)); },
      async (h) => { await h.delete(schema.codeUsageDaily).where(eq(schema.codeUsageDaily.user_id, userId)); },
      async (h) => { await h.delete(schema.coworkUsageDaily).where(eq(schema.coworkUsageDaily.user_id, userId)); },
      // First dates kept past retention for So What's waves (migration 0057).
      async (h) => { await h.delete(schema.pulseFirstDates).where(eq(schema.pulseFirstDates.user_id, userId)); },
      // OpenAI spend (migration 0043): hourly costs, ChatGPT reply times, Codex turns.
      async (h) => { await h.delete(schema.openaiCosts).where(eq(schema.openaiCosts.user_id, userId)); },
      async (h) => { await h.delete(schema.openaiReplies).where(eq(schema.openaiReplies.user_id, userId)); },
      async (h) => { await h.delete(schema.codexTurns).where(eq(schema.codexTurns.user_id, userId)); },
      async (h) => { await h.delete(schema.codexActions).where(eq(schema.codexActions.user_id, userId)); },
      async (h) => { await h.delete(schema.agentActions).where(eq(schema.agentActions.user_id, userId)); },
      async (h) => { await h.delete(schema.codeSpecSteps).where(eq(schema.codeSpecSteps.user_id, userId)); },
      async (h) => { await h.delete(schema.chatgptSessionTime).where(eq(schema.chatgptSessionTime.user_id, userId)); },
      async (h) => { await h.delete(schema.codeOtelMetrics).where(eq(schema.codeOtelMetrics.user_id, userId)); },
      async (h) => { await h.delete(schema.otelCumulativeSeries).where(eq(schema.otelCumulativeSeries.user_id, userId)); },
      // user-scope metric rows only — org/dept aggregates are not personal data
      async (h) => { await h.delete(schema.codeMetrics).where(and(eq(schema.codeMetrics.scope_type, 'user'), eq(schema.codeMetrics.scope_id, userId))); },
      async (h) => { await h.delete(schema.codeMetricsVendor).where(and(eq(schema.codeMetricsVendor.scope_type, 'user'), eq(schema.codeMetricsVendor.scope_id, userId))); },
      // GDPR: user-scope weekly briefing prose (contains the
      // person's display name, generated by lib/pulse/briefings/weekly.ts) —
      // org/dept-scope briefings are not personal data and survive.
      async (h) => { await h.delete(schema.pulseBriefings).where(and(eq(schema.pulseBriefings.scope_type, 'user'), eq(schema.pulseBriefings.scope_id, userId))); },
      // use-case ownership: null the attribution (mirrors pulse_skills), and
      // delete junction rows (user_id is in the PK — cannot be nulled; the
      // pre-aggregated weekly counts in use_case_activation_weeks survive).
      async (h) => { await h.update(schema.useCases).set({ owner_user_id: null }).where(eq(schema.useCases.owner_user_id, userId)); },
      async (h) => { await h.delete(schema.useCaseWeekMatches).where(eq(schema.useCaseWeekMatches.user_id, userId)); },
      // Coaching acknowledgements — FK ON DELETE CASCADE would
      // also cover this, but it's deleted explicitly here (same convention
      // as the rest of this list) rather than relied on implicitly.
      async (h) => { await h.delete(schema.coachingAcks).where(eq(schema.coachingAcks.user_id, userId)); },
      // OTel identity conflicts (migration 083 / PG 0024): conflicts naming the
      // person on either side, merge aliases pointing at them, and the alias
      // keyed by their own email (an email is personal data too).
      async (h) => { await h.delete(schema.otelIdentityConflicts).where(or(eq(schema.otelIdentityConflicts.existing_user_id, userId), eq(schema.otelIdentityConflicts.new_user_id, userId))); },
      async (h) => { await h.delete(schema.otelIdentityAliases).where(eq(schema.otelIdentityAliases.user_id, userId)); },
      // The OpenAI accounts this person resolved to (migration 0048).
      async (h) => { await h.delete(schema.openaiIdentityUsers).where(eq(schema.openaiIdentityUsers.user_id, userId)); },
      // Their department changes (migration 0049).
      async (h) => { await h.delete(schema.departmentHistory).where(eq(schema.departmentHistory.user_id, userId)); },
      async (h) => { if (userRows[0].email) await h.delete(schema.otelIdentityAliases).where(eq(schema.otelIdentityAliases.email, String(userRows[0].email).toLowerCase())); },
    ];
    const preResult = await savepointEach(tx, preOps, async (h, op) => { await op(h); });

    // 3. Core message / event tables (now safe — no more Pulse children
    // pointing at them). NOT tolerated — these must succeed for the erasure
    // to be considered complete, matching the original code (no try/catch).
    counts.cowork_messages = rowsAffected(await tx.delete(schema.coworkMessages).where(eq(schema.coworkMessages.user_id, userId)));
    counts.cowork_sessions = rowsAffected(await tx.delete(schema.coworkSessions).where(eq(schema.coworkSessions.user_id, userId)));
    // What they did as a lead or admin is kept by email: the record stays, their email goes. Their
    // own questions to Ask the data go with them.
    const emails = person.emails.map(e => e.toLowerCase());
    if (emails.length > 0) {
      const done = schema.coachingActions, dl = schema.decisionLog, ask = schema.askLog;
      await tx.delete(ask).where(inArray(sql`lower(${ask.asked_by})`, emails));
      await tx.update(dl).set({ decided_by: 'erased' }).where(inArray(sql`lower(${dl.decided_by})`, emails));
      await tx.update(done).set({ done_by: 'erased' }).where(inArray(sql`lower(${done.done_by})`, emails));
    }
    // users.manager_id is a NO ACTION self-FK — erasing a manager must not
    // fail, and reports must not point at a deleted user.
    await tx.update(schema.users).set({ manager_id: null }).where(eq(schema.users.manager_id, userId));
    counts.otel_events = rowsAffected(await tx.delete(schema.otelEvents).where(eq(schema.otelEvents.user_id, userId)));
    counts.compliance_events = rowsAffected(await tx.delete(schema.complianceEvents).where(eq(schema.complianceEvents.user_id, userId)));
    counts.analytics_snapshots = rowsAffected(await tx.delete(schema.analyticsSnapshots).where(eq(schema.analyticsSnapshots.user_id, userId)));
    counts.alerts = rowsAffected(await tx.delete(schema.alerts).where(eq(schema.alerts.user_id, userId)));

    // 4. Agent records (agents.user_id → users.id, no CASCADE) — tolerated.
    const postOps: Op[] = [
      async (h) => { await h.delete(schema.agents).where(eq(schema.agents.user_id, userId)); },
    ];
    const postResult = await savepointEach(tx, postOps, async (h, op) => { await op(h); });

    // Any tolerated op that actually failed means erasure is INCOMPLETE —
    // abort the whole transaction rather than let it commit silently (see the
    // header comment above preOps for why bounded-not-unbounded tolerance is
    // now required).
    const allErrors = [...preResult.errors, ...postResult.errors];
    if (allErrors.length > 0) {
      const messages = allErrors.map((e) => (e.error instanceof Error ? e.error.message : String(e.error)));
      throw new Error(`erasure incomplete: ${allErrors.length} operation(s) failed during GDPR erasure for user ${userId}: ${messages.join('; ')}`);
    }

    // 5. Delete user row — CASCADE handles pulse_user_prefs,
    //    cowork_mcp_invocations, cowork_skill_invocations automatically.
    await tx.delete(schema.users).where(eq(schema.users.id, userId));

    // 6. Kept page figures name people: cleared on every copy of the Hub, with the erasure itself.
    await clearSharedFigures(tx, '');
  });

  return counts;
}
