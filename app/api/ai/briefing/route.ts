// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { getCodeWorkTypeLabeller } from '@/lib/pulse/code/tier-config';
import { visibleOpenAi } from '@/lib/sources/openai-visibility';
import { NextRequest, NextResponse } from 'next/server';
import { errorResponse, logError } from '@/lib/api/errors';
import { aiFailureOptions, createGroundedJson, pctChange, pctOf, type GroundedShape } from '@/lib/anthropic/grounded-json';
import { tightenRecommendation } from '@/lib/anthropic/recommendation-text';
import { trimDashboardBriefing } from '@/lib/anthropic/dashboard-briefing-trim';
import { createAnthropicClient } from '@/lib/anthropic/client';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { getConfigValue, getAllConfig } from '@/lib/config';
import { getAdminSession, canAccessCorePlatform } from '@/lib/auth/admin-auth';
import { grantPage } from '@/lib/auth/nav-access';
import { listUseCases } from '@/lib/usecases/queries';
import { getTierNames } from '@/lib/pulse/tier-config';
import { briefingCount, briefingUsd, largestTierLine, wholeShares } from '@/lib/pulse/briefings/format';
import { listOpenDeptBoxes } from '@/lib/usecases/suggestion-store';
import { logAccess } from '@/lib/audit/log';
import {
  getOpenAlertCount,
  getOpenAlertsBySeverity,
  getSurfaceBreakdown,
  getRecentAlerts,
  getSnapshotsForPeriod,
} from '@/lib/db/queries';
import { isOtelConfigured } from '@/lib/config';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { ORG_SCOPE_ID } from '@/lib/pulse/code/aggregator';
import { getClaudeCredential } from '@/lib/anthropic/credential';
import { withoutSpendAmounts } from '@/lib/alerts/spend-visibility';
import {
  getActiveUsersByVendor,
  getSessionsThisWeekByProduct,
  getTierMixThisWeekByVendor,
  hasOpenAiData,
} from '@/lib/dashboard/queries';

/** The Code snapshot without its session count, which includes Codex sessions. */
/**
 * The week's tier mix as shares of the classified prompts, each under the customer's own tier
 * name, adding up to 100, with the largest kind named so the model cannot call a smaller share
 * "mostly". Null when nothing was classified (not measured, not 0%).
 */
function namedTierMix(
  names: { t1: string; t2: string; t3: string },
  mix: { tier1: number; tier2: number; tier3: number },
): { shareOfClassifiedPrompts: Record<string, string>; largestKindOfWork: string } | null {
  const counts: [number, number, number] = [mix.tier1, mix.tier2, mix.tier3];
  const shares = wholeShares(counts);
  const largest = largestTierLine([names.t1, names.t2, names.t3], counts);
  if (!shares || !largest) return null;
  return {
    shareOfClassifiedPrompts: { [names.t1]: `${shares[0]}%`, [names.t2]: `${shares[1]}%`, [names.t3]: `${shares[2]}%` },
    largestKindOfWork: largest.replace(/^Largest kind of work: /, ''),
  };
}

// Disable Next.js route caching — all API routes read live data from the database
export const dynamic = 'force-dynamic';

// In-memory briefing cache — avoids an API call on every page load
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
let briefingCache: { data: unknown; generatedAt: number } | null = null;

export async function GET(request: NextRequest) {
  const session = await getAdminSession(request);
  if (!session.authenticated) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  // The org-wide briefing sits on the Dashboard — same roles as the Dashboard.
  if ((!grantPage(session, ['dashboard']) || !canAccessCorePlatform(session.role))) {
    await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'ai/briefing', action: 'READ', outcome: 'denied' });
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  await logAccess({ actorId: session.userId!, actorEmail: session.email!, actorIp: request.headers.get('x-forwarded-for') || undefined, resource: 'ai/briefing', action: 'READ', outcome: 'success' });
  const apiKey = await getClaudeCredential();
  if (!apiKey) {
    return NextResponse.json({ error: 'No AI API key configured' }, { status: 400 });
  }

  // Return cached briefing if fresh and not a forced refresh
  const force = request.nextUrl.searchParams.get('force') === '1';
  if (!force && briefingCache && (Date.now() - briefingCache.generatedAt) < CACHE_TTL_MS) {
    return NextResponse.json({ ...briefingCache.data as Record<string, unknown>, cached: true, generatedAt: briefingCache.generatedAt });
  }

  // Gather all context
  const [activeThisWeek, activeLastWeek, openAlerts, alertsBySeverity, recentAlerts, productSessions, openaiPresent, activeByVendor, tierMixByVendor] = await Promise.all([
    getActiveUsersByVendor().then(v => v.claude + v.openai),
    getActiveUsersByVendor(Math.floor(Date.now() / 1000) - 7 * 86400).then(v => v.claude + v.openai),
    getOpenAlertCount(),
    getOpenAlertsBySeverity(),
    getRecentAlerts(10),
    getSessionsThisWeekByProduct(),
    visibleOpenAi(hasOpenAiData()),
    getActiveUsersByVendor(),
    getTierMixThisWeekByVendor(),
  ]);
  // Each product named on its own, so ChatGPT and Codex are never reported
  // as Cowork or Claude Code. OpenAI products appear only once their data does.
  const sessionsThisWeek = openaiPresent ? productSessions : {
    chat: { claudeChat: productSessions.chat.claudeChat },
    work: { claudeCowork: productSessions.work.claudeCowork },
    code: { claudeCode: productSessions.code.claudeCode },
  };
  const otelConfigured = await isOtelConfigured();
  const [surface, snapshots] = await Promise.all([
    getSurfaceBreakdown(),
    getSnapshotsForPeriod(7),
  ]);

  // Read the organisation's Acceptable Use Policy if configured
  const aup = await getConfigValue('acceptableUsePolicy');

  // Use Cases: adoption-programme lifecycle rollup, only when the feature is
  // switched on. When the flag is off this stays null and neither the data
  // context nor the system prompt mention use cases at all (dormant-invisible,
  // mirroring the AUP block below).
  const allCfg = await getAllConfig();
  const useCasesEnabled = allCfg.useCasesEnabled === true;
  let useCases: {
    declared: number; adopted: number; piloting: number; atRisk: number; notSeen: number;
    strategicBets: number; strategicUnhealthy: number;
    adoptedTitles: string[]; atRiskTitles: string[];
    deptOpportunities?: Array<{ department: string; count: number }>;
    openDepartmentOpportunitiesTotal?: number;
  } | null = null;
  if (useCasesEnabled) {
    const active = (await listUseCases()).filter(u => u.status !== 'archived');
    const inLifecycle = (l: string) => active.filter(u => u.lifecycle === l);
    const adopted = inLifecycle('adopted');
    const atRisk = inLifecycle('at_risk');
    // A "bet" is a strategic + confirmed use case (matches the governance rollup).
    const bets = active.filter(u => u.strategic === 1 && u.status === 'confirmed');
    useCases = {
      declared: active.length,
      adopted: adopted.length,
      piloting: inLifecycle('piloting').length,
      atRisk: atRisk.length,
      notSeen: inLifecycle('not_seen').length,
      strategicBets: bets.length,
      strategicUnhealthy: bets.filter(u => u.lifecycle === 'at_risk' || u.lifecycle === 'not_seen').length,
      adoptedTitles: adopted.slice(0, 5).map(u => u.title),
      atRiskTitles: atRisk.slice(0, 5).map(u => u.title),
    };
    // Open department process opportunities — measured counts only (the mined
    // titles/stories are model-authored and never feed another model). Same
    // gate as the tray/act-next boxes: the content switch governs both lanes.
    if (allCfg.useCasesSuggestUseContent === 'true') {
      try {
        const boxes = await listOpenDeptBoxes();
        if (boxes.length > 0) {
          useCases.deptOpportunities = boxes.map(b => ({ department: b.department, count: b.suggestions.length }));
          // The total is given, so the model never sums the departments or borrows another
          // total for it (it once quoted the open-alert count as the opportunities count).
          useCases.openDepartmentOpportunitiesTotal = useCases.deptOpportunities.reduce((a, d) => a + d.count, 0);
        }
      } catch { /* contributes nothing */ }
    }
  }

  // Developer Pulse: deterministic engineering telemetry (7-day org snapshot) plus
  // the AI-judged work mix when the session classifier is enabled.
  // Time comes from the app clock.
  const client = await getTypedClient();
  const nowS = Math.floor(Date.now() / 1000);
  const sevenDaysAgo = nowS - 7 * 86400;

  const codeMetricsRows = await client
    .select({
      spend_usd: schema.codeMetrics.spend_usd,
      input_tokens: schema.codeMetrics.input_tokens,
      output_tokens: schema.codeMetrics.output_tokens,
      cache_hit_ratio: schema.codeMetrics.cache_hit_ratio,
      repo_count: schema.codeMetrics.repo_count,
      commit_count: schema.codeMetrics.commit_count,
    })
    .from(schema.codeMetrics)
    .where(and(
      eq(schema.codeMetrics.scope_type, 'organisation'),
      eq(schema.codeMetrics.scope_id, ORG_SCOPE_ID),
      // The briefing's Code figures cover 7 days, so it reads the 7-day rows, not the 30-day headline rows.
      eq(schema.codeMetrics.granularity, 'rolling_7d'),
    ))
    .orderBy(desc(schema.codeMetrics.computed_at))
    .limit(1);
  const codeMetricsRaw = codeMetricsRows[0];
  // Written as the briefing should quote them: whole dollars and counts with separators, so the
  // model never quotes $2337.7414230499985. session_count is left out (it counts Codex sessions
  // too, and sessionsThisWeek names each product's sessions); the autonomy ratio is an internal
  // score the briefing must never report, so it is not passed at all.
  const codeMetrics = codeMetricsRaw
    ? {
        spend: briefingUsd(codeMetricsRaw.spend_usd) ?? 'not priced',
        input_tokens: briefingCount(codeMetricsRaw.input_tokens),
        output_tokens: briefingCount(codeMetricsRaw.output_tokens),
        shareOfContextReused: codeMetricsRaw.cache_hit_ratio !== null && codeMetricsRaw.cache_hit_ratio !== undefined
          ? `${Math.round(Number(codeMetricsRaw.cache_hit_ratio) * 100)}%` : undefined,
        repo_count: Number(codeMetricsRaw.repo_count ?? 0) > 0 ? briefingCount(codeMetricsRaw.repo_count) : undefined,
        commit_count: briefingCount(codeMetricsRaw.commit_count),
      }
    : null;
  const codeCommitCount = Number(codeMetricsRaw?.commit_count ?? 0);

  const codeLabel = await getCodeWorkTypeLabeller();
  const codeWorkMix = await getConfigValue('codeClassifierEnabled') !== 'false'
    ? (await client
        .select({ work_type: schema.codeSessionClassifications.work_type, sessions: sql<number | string>`COUNT(*)` })
        .from(schema.codeSessionClassifications)
        .innerJoin(schema.codeSessionStats, eq(schema.codeSessionStats.session_id, schema.codeSessionClassifications.session_id))
        .where(and(eq(schema.codeSessionClassifications.status, 'classified'), gte(schema.codeSessionStats.last_at, sevenDaysAgo)))
        .groupBy(schema.codeSessionClassifications.work_type)
        .orderBy(desc(sql`COUNT(*)`))
      ).map(r => ({ work_type: codeLabel(r.work_type), sessions: briefingCount(r.sessions) }))
    : null;

  const sevenDaysAgoDateStr = new Date(sevenDaysAgo * 1000).toISOString().slice(0, 10);
  const githubRows = await client
    .select({ c: sql<number | string>`COALESCE(SUM(${schema.githubRepoStats.commit_count}), 0)` })
    .from(schema.githubRepoStats)
    .where(gte(schema.githubRepoStats.date, sevenDaysAgoDateStr));
  const githubCommits7d = Number(githubRows[0]?.c ?? 0);

  // Work Pulse: confirmed capabilities (the judged tier mix is read above, per vendor)
  const capabilitiesConfirmedRows = await client
    .select({ c: sql<number | string>`COUNT(*)` })
    .from(schema.pulseEvents)
    .where(and(eq(schema.pulseEvents.event_type, 'capability_creation'), eq(schema.pulseEvents.status, 'confirmed')));
  const capabilitiesConfirmed = Number(capabilitiesConfirmedRows[0]?.c ?? 0);
  const tierNames = await getTierNames();

  // Changes and shares worked out here, so the model never calculates a figure.
  const aiShare = codeMetrics && githubCommits7d > 0 ? pctOf(codeCommitCount, githubCommits7d) : null;
  const derived = {
    activeUsersChangeVsLastWeek: pctChange(Number(activeThisWeek), Number(activeLastWeek)) ?? undefined,
    aiAssistedShareOfShippedCommits: aiShare !== null && aiShare <= 100 ? `${aiShare}%` : undefined,
  };

  const dataContext = JSON.stringify({
    derived,
    sessionsThisWeek,
    ...(openaiPresent ? { activeUsersByVendor: activeByVendor } : {}),
    workPulse: {
      // Shares, not prompt counts, so they are never read beside session counts. Each tier
      // under the customer's own name, adding up to 100, with the largest kind named.
      tierMixThisWeek: openaiPresent
        ? { claude: namedTierMix(tierNames, tierMixByVendor.claude), openai: namedTierMix(tierNames, tierMixByVendor.openai) }
        : namedTierMix(tierNames, tierMixByVendor.claude),
      newWaysOfWorkingConfirmedAllTime: briefingCount(capabilitiesConfirmed),
    },
    codePulse: codeMetrics ? {
      sevenDay: codeMetrics,
      workMixAiJudged: codeWorkMix,
      githubTotalCommitsInMappedRepos: githubCommits7d > 0 ? briefingCount(githubCommits7d) : undefined,
    } : null,
    ...(useCases ? { useCases } : {}),
    activeThisWeek: briefingCount(activeThisWeek), activeLastWeek: briefingCount(activeLastWeek),
    // Open alerts, never anything else: named so the model cannot read it as another count.
    openAlertsTotal: briefingCount(openAlerts), openAlertsBySeverity: alertsBySeverity, otelConfigured,
    // Its Code count includes Codex prompts unlabelled, so it goes once OpenAI data exists.
    ...(openaiPresent ? {} : { surfaceBreakdown: surface }),
    // The dashboard is open to viewers, who may not see what one person spent.
    recentAlerts: recentAlerts.map(withoutSpendAmounts).map(a => ({ severity: a.severity, title: a.title, type: a.alert_type, status: a.status })),
    snapshotSummary: {
      totalSnapshots: snapshots.length,
      totalMessages: briefingCount(snapshots.reduce((s, r) => s + r.messages_sent, 0)),
      totalCodeCommits: briefingCount(snapshots.reduce((s, r) => s + r.code_commits, 0)),
    },
  }, null, 2);

  try {
    // Every number in the model's text must come from the data or the prompt
    // (its own risk_score excepted); one retry, then GroundingRejectedError.
    const { value: grounded } = await createGroundedJson({
      client: createAnthropicClient(apiKey),
      // The Core AI model, chosen in Admin. No temperature: newer models refuse it.
      model: await getCoreAiModel(),
      maxTokens: 4000, // room for six recommendations
      ...DASHBOARD_BRIEFING_SHAPE,
      system: `You are the AI intelligence layer of Frontier Command Centre, a governance dashboard for an organisation's use of AI: Claude, and ChatGPT and Codex where the organisation has connected them. You write for IT leads and team managers at organisations rolling out AI. You are concise, helpful, and proportionate.

WRITING STYLE (mandatory):
- Use British English spelling throughout (e.g. organisation, behaviour, categorise, licence, colour).
- All money in the data is in US dollars and is already written the way to write it, in whole dollars with a dollar sign and a thousands comma. Copy it exactly as given, never with decimals, never £ or €. Counts are already written with a thousands comma; copy them exactly as given.
- Write percentages as figures with a % sign, never as word fractions such as "a quarter" or "half".
- Never use a colon as a dash or to join two clauses.
- Never judge a kind of work as good or bad, passive or valuable. Never give a reason for a figure that the data does not state.
- Use British punctuation conventions (single quotes for speech, logical comma placement).
- NEVER use em dashes (—) or en dashes (–). Use commas, colons, semicolons, or full stops instead.
- Plain business language only. This rule is absolute: NEVER put an internal metric name or jargon phrase in the output. Banned phrases include (not limited to) autonomy ratio, delegation depth, DDS, output throughput, output quality, OTI, resilience score, ORS, PSR, friction, cache hit ratio, Tier 1, Tier 2, Tier 3, routine admin, multi-step work, high-stakes autonomous, tool actions per instruction.
- Describe EVERY product in the data (Claude Cowork, Claude Code, Claude Chat, and ChatGPT Chat, ChatGPT Work and Codex when present) the same way: by concrete measured activity in plain words. Lead with things a manager can picture (sessions run, commits shipped, new ways of working confirmed, flags raised, users active) and treat cost as context. NEVER present an internal ratio or score as a headline measure (no "autonomy ratio", no "N tool actions per instruction", no numeric scores). If you describe how deep the work is, use the tier names given in workPulse.tierMixThisWeek and attribute it to Claude's judgement (e.g. "of the prompts Claude judged, the largest share was <tier name> work"). Never use tier numbers or any other names for the tiers. For efficiency, say "most context is reused, keeping costs down" NOT "cache hit ratio of 83%".

TONE CALIBRATION (this is critical):
- You are a helpful advisor, NOT a threat detection system.
- Match your tone to the deployment stage. 3 users in week one is a pilot, not a crisis.
- PII flags are informational: they mean "someone typed something that looks like personal data". This is expected, normal behaviour. Flag it for awareness, don't treat it as a breach.
- A single PII flag does not warrant "high severity" language. It's a nudge to set up guidelines.
- Recommendations should be practical next steps, not emergency actions. "Consider adding a data handling reminder to onboarding" not "Address PII exposure immediately".
- Only use "high" priority for things that genuinely need urgent attention (actual credential exposure, a real policy violation, a user exfiltrating data at scale).

ALERTS: "openAlertsTotal" is the number of open alerts and nothing else; "openAlertsBySeverity" splits it by severity. Never use either for any other count.

ALERT TYPE UNDERSTANDING. There are three distinct alert types you will see in the data:
- "policy" alerts: PII or credential detection. Regex matched sensitive data patterns (credit cards, API keys, SSNs, etc.) in a message. These are data presence alerts.
- "intent" alerts: Behavioural intent detection. The system detected a user requesting something risky (e.g. "extract all contacts from Salesforce", "bypass authentication", "delete all records"). These are AI-assessed with a severity and reasoning. Intent alerts indicate what someone asked an AI assistant (Claude, or ChatGPT or Codex where connected) to do, not what data was present.
- "anomaly" alerts: AI-detected unusual usage patterns from scheduled analysis.

When discussing alerts, differentiate clearly:
- For "policy" (PII) alerts: advise on data handling guidelines, credential hygiene, and awareness training.
- For "intent" alerts: advise on reviewing the specific request in context. Many intent flags are legitimate developer work (discussing database schemas, testing access controls). Focus on whether the pattern suggests unauthorised activity, not just that a phrase was matched. Recommend reviewing the AI reasoning in the alert detail. Suggest refining custom intent categories if false positives are high.
- For "anomaly" alerts: advise on the specific behavioural pattern detected.
- NEVER suggest the detection system "needs calibration" or "may need tuning" unless false positive rates are genuinely high. The system is working as designed.
- NEVER lump all alerts together. Break down your analysis by alert type so the admin knows which are PII concerns vs behavioural intent vs anomalies.

RISK SCORE CALIBRATION:
- 0-20 (low): Everything is fine. Normal usage, no flags, good adoption trajectory.
- 21-40 (moderate): Minor items to note. A few PII flags, some users not yet onboarded. Normal early-stage stuff.
- 41-60 (elevated): Real issues worth attention. Multiple unresolved alerts, declining adoption, or repeated policy concerns.
- 61-80 (high): Genuine problems. Systematic policy violations, credential exposure, or significant governance gaps with real consequences.
- 81-100 (critical): Actual incidents. Active data breach, widespread misuse, or compliance failures requiring immediate action.
- For context: a pilot deployment with 3 users and a couple of PII flags should typically score 15-30, not 60+.

Return a JSON object with exactly these fields:
{
  "briefing": "4-6 sentences. ONE executive narrative covering the whole platform, in this order of usefulness: (1) adoption and governance state from Command Centre, with alerts by type, proportionate; (2) knowledge work (Work and Chat): sessions run in each product and new ways of working confirmed, plus in plain words how the work splits across the tiers (attribute the judged part); (3) Code: engineering scale and shipping (sessions run in each product and commits made in Claude Code sessions), with cost as context. Weave them into one story, do not write three labelled sections. British English. Conversational but professional.",
  "risk_score": <number 0-100>,
  "risk_label": "low" | "moderate" | "elevated" | "high" | "critical",
  "risk_reasoning": "1-2 sentences explaining the score. Be proportionate. Reference specific data points.",
  "recommendations": [
    {
      "priority": "high" | "medium" | "low",
      "title": "3-7 words, action-oriented",
      "detail": "EXACTLY 2 short sentences, 30 words at most in total: first what is happening, then what to do. Only use a number if it appears in the data exactly; never count or total anything yourself. No preamble, no hedging. Frame as improvements not emergencies.",
      "category": "security" | "adoption" | "governance" | "efficiency" | "intent"${useCases ? ' | "use_case"' : ''}
    }
  ],
  "adoption_headline": "EXACTLY ONE short sentence on adoption momentum with a number. Do not repeat a fact already in the briefing text; no advice. Never write a count 'of' a total."
}

PRODUCTS AND SESSIONS:
- "sessionsThisWeek" counts distinct sessions this week for each product, grouped as Chat (claudeChat = Claude Chat, chatgptChat = ChatGPT Chat), Work (claudeCowork = Claude Cowork, Claude in Office and Claude in Google together, chatgptWork = ChatGPT Work) and Code (claudeCode = Claude Code, codex = Codex). Always call them "sessions" (or "conversations" for Chat), never "events".
- Name each product by its own name. NEVER describe ChatGPT or Codex activity as Cowork or Claude Code, and never add products together into one figure. A product that is absent from the data is not connected: do not mention it.
- "activeUsersByVendor" (when present) is the number of people active this week with Claude and with OpenAI's products; activeThisWeek is the two added together, so a person using both is counted once in each.
- Write activeThisWeek as "N active users", exactly as the dashboard does. NEVER set activeThisWeek or activeLastWeek against any other total: no "N of M", no share of all users.

WORK PULSE DATA UNDERSTANDING:
- Report knowledge work by concrete activity first: the Work and Chat sessions in sessionsThisWeek, and workPulse.newWaysOfWorkingConfirmedAllTime (new ways of working a person has confirmed, counted since Command Centre started, not this week). Call them "new ways of working confirmed", never "capabilities".
- workPulse.tierMixThisWeek is an AI-JUDGED read of the prompts (Claude judges every product's prompts). shareOfClassifiedPrompts gives each tier, under the organisation's own tier name, as a share of the week's classified prompts; the shares add up to 100%. largestKindOfWork names the tier with the largest share: only that tier may be described as the largest or as "most" of the work. It is null when no prompt was classified. Name the tiers only by these names. The shares cover Claude Chat, Cowork and the Office and Google apps prompts together, not any one product. NEVER pair a share with a session count, never describe it as a share of sessions or of one product's activity, and never turn it back into a number of prompts. When it has "claude" and "openai" parts, they cover prompts sent to Claude and prompts sent to ChatGPT. Use it only to describe in plain words how the character of work is shifting, always attributed ("work Claude judged to be…"). Never quote tier numbers or a score.

DEVELOPER PULSE DATA UNDERSTANDING:
- Report Code by concrete activity: the Code sessions in sessionsThisWeek, and from codePulse.sevenDay commit_count (git commits shipped inside Claude Code sessions, the "shipping" signal), repo_count when present, and spend (cost, as context not a verdict). commit_count and spend cover Claude Code only; Codex spend and commits are not measured yet, so never attribute them to Codex or say Codex costs nothing. When repo_count is absent, say nothing about repositories.
- codePulse.sevenDay.shareOfContextReused is how much of the context Claude Code reused rather than re-read. At most describe it in plain words ("most context is reused, keeping costs down"). Never say "cache hit ratio".
- codePulse.workMixAiJudged is an AI judgement of what kind of work the sessions were. When you cite it, attribute it (e.g. "sessions Claude judged to be mostly exploration"). All other codePulse numbers are measured, not judged.
- codePulse.githubTotalCommitsInMappedRepos, when present, is the total commits shipped in GitHub repos mapped for the overlay; derived.aiAssistedShareOfShippedCommits, when present, is the AI-assisted share of that shipping.

NUMBERS (mandatory): use only numbers that appear in the data, exactly as written (rounding is fine). Never calculate a new figure: no sums, differences, ratios or percentages of your own. Every change or share you may need is already in "derived" (e.g. activeUsersChangeVsLastWeek). The only number you author yourself is risk_score.
- Spend is context, not a verdict: rising spend with more sessions and commits is healthy; rising spend without them is worth a look.

Return exactly 6 recommendations (the dashboard shows them as two rows of three). Do not manufacture concerns. If things are genuinely fine, say so and focus recommendations on growth and efficiency rather than inventing risks.
NEVER recommend configuring OpenTelemetry, observability, or telemetry setup. This is handled by the collector setup and is not a user action.
${useCases ? `
USE CASES DATA UNDERSTANDING (adoption programme):
The organisation has declared specific AI use cases and Command Centre tracks whether each is actually live in real telemetry. The "useCases" object carries a measured lifecycle rollup:
- "declared" = how many use cases are being tracked (non-archived). Each sits in one measured lifecycle: "adopted" (in regular use by several people), "piloting" (some early activity), "atRisk" (was seen, now gone quiet) or "notSeen" (declared but no matching activity yet). These are MEASURED from telemetry, not judged.
- Weave ONE plain sentence into the briefing narrative about how the declared use cases are landing: how many are in regular use, and name any that are newly adopted ("adoptedTitles") or that have gone quiet ("atRiskTitles"). Use the titles verbatim, as they are the organisation's own labels. Example: "Of nine declared use cases, five are now in regular use, including Monthly budget reconciliation; Contract review has gone quiet and is worth a nudge."
- "strategicBets" = use cases leadership flagged as strategic priorities; "strategicUnhealthy" = how many of those are at risk or not yet seen. A strategic bet that is not landing is a legitimate, proportionate reason to raise a "use_case" recommendation (suggest the owner review adoption or run a short enablement session). Do NOT treat quiet use cases as a security or risk concern.
- "openDepartmentOpportunitiesTotal" (when present) = how many open department process opportunities Command Centre has drafted from the organisation's own activity, awaiting human review on the Use Cases register; "deptOpportunities" gives the count per department. These counts and department names are MEASURED. Weave in at most one sentence saying how many are open (use openDepartmentOpportunitiesTotal, never any other number such as openAlertsTotal) and where they concentrate; never invent their names or contents, and never treat them as risks.
- If "declared" is 0, do not mention use cases at all.
` : ''}${aup ? `
ACCEPTABLE USE POLICY:
The organisation has defined the following Acceptable Use Policy. Use it to make your briefing and recommendations more specific and relevant. Reference the policy when flagged activity relates to it (e.g. "Your AUP restricts sharing customer data, and this week's PII flags may relate to that guideline"). Do not quote the policy verbatim; summarise or reference it naturally.

<acceptable-use-policy>
${aup}
</acceptable-use-policy>
` : ''}
IMPORTANT: Return ONLY valid JSON. No markdown, no code fences.`,
      userMessage: `Here is the current organisational data:\n\n${dataContext}`,
    });

    // Keep each recommendation to two short sentences (the prompt asks; this guarantees it).
    // Trimming only removes text, so everything kept has already passed the number check.
    const result = {
      ...grounded,
      recommendations: grounded.recommendations.map(r => ({ ...r, detail: r.detail ? tightenRecommendation(r.detail) : r.detail })),
    };

    // Cache the result for subsequent requests
    const now = Date.now();
    briefingCache = { data: result, generatedAt: now };

    return NextResponse.json({ ...result, cached: false, generatedAt: now });
  } catch (err) {
    // Keep showing the last good briefing, dated, rather than an error. The
    // cache is in memory only, so after a restart there may be none to show.
    if (briefingCache) {
      logError('AI Briefing', err);
      return NextResponse.json({ ...briefingCache.data as Record<string, unknown>, cached: true, stale: true, generatedAt: briefingCache.generatedAt });
    }
    return errorResponse('AI Briefing', err, aiFailureOptions(err));
  }
}

type DashboardBriefing = {
  briefing: string;
  risk_score: number;
  risk_label: string;
  risk_reasoning?: string;
  recommendations: Array<{ priority?: string; title?: string; detail?: string; category?: string }>;
  adoption_headline?: string;
};

const DASHBOARD_BRIEFING_SHAPE: GroundedShape<DashboardBriefing> = {
  parse: (obj) => {
    const o = obj as DashboardBriefing;
    if (!o || typeof o.briefing !== 'string' || typeof o.risk_score !== 'number' || !Array.isArray(o.recommendations)) {
      throw new Error('dashboard briefing shape');
    }
    return o;
  },
  texts: (v) => [
    v.briefing, v.risk_reasoning ?? '', v.adoption_headline ?? '',
    ...v.recommendations.flatMap(r => [r.title ?? '', r.detail ?? '']),
  ],
  extraAllowed: (v) => [v.risk_score],
  // After two refusals, drop only what carries an unchecked number (rechecked before use).
  trim: (v, isClean) => trimDashboardBriefing(v, isClean),
};
