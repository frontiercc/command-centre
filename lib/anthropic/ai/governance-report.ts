// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The governance report: gathers each section, then asks the model to write it up.
import { withoutSpendAmounts } from '@/lib/alerts/spend-visibility';
import { withThinkingOff } from '@/lib/anthropic/thinking';
import { LONG_AI_CALL_TIMEOUT_MS } from '@/lib/anthropic/client';
import { eq, and, gte, lt, sql } from 'drizzle-orm';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { extractText } from '@/lib/anthropic/constants';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { queueAiCall } from '@/lib/ingestion/scheduler';
import { getClient } from '@/lib/anthropic/ai/client';
import { getSnapshotsForPeriod } from '@/lib/db/queries';
import {
  buildGdprSection,
  buildLgpdSection,
  buildEuAiActSection,
  buildIso27001Section,
  buildIso42001Section,
  buildComplianceGaps,
} from '@/lib/reports/compliance-sections';

export async function generateGovernanceReport(
  periodStart: string,
  periodEnd: string,
  sections?: string[],
  department?: string
): Promise<string> {
  // If sections provided, use them; otherwise include all
  const include = (id: string) => !sections || sections.includes(id);
  const snapshots = await getSnapshotsForPeriod(30);
  const {
    getAlerts,
    getCoworkSessionCount,
    hasCoworkContent,
    getRecentCoworkSessions,
  } = await import('@/lib/db/queries');
  const coworkSessions = await getCoworkSessionCount();
  const { getDataSourceStatus } = await import('@/lib/config');
  const dataSources = await getDataSourceStatus();

  // Add otelCowork check: count users sourced from OTel
  const dbClient = await getTypedClient();
  const otelUserCountRows = await dbClient
    .select({ c: sql<number | string>`count(*)` })
    .from(schema.users)
    .where(eq(schema.users.source, 'otel'));
  dataSources.otelCowork = Number(otelUserCountRows[0]?.c ?? 0) > 0;

  // Capture-path labels. These used to be hardcoded to "Local Agent" on every
  // surface, which predates the OTel pivot and is simply wrong on an OTel
  // deployment — a compliance report claiming the wrong capture mechanism (and,
  // for Cowork, claiming assistant responses are stored when they are not) is
  // worse than no statement at all. Derived from live signals instead:
  // users.source='otel' for the OTLP path, the Claude Chat rows' own source for Chat.
  const otelPath = dataSources.otelCowork;

  // Prompts per product (Claude Chat, Cowork, Code; ChatGPT Chat, Work, Codex),
  // with the dashboard's own product rule, so no OpenAI row is counted under a
  // Claude name. The Claude counts below leave OpenAI rows out.
  const { getProductFigures, productsForMessages } = await import('@/lib/reports/product-figures');
  const { vendorClause } = await import('@/lib/dashboard/product-sql');
  const periodStartS = Math.floor(new Date(periodStart).getTime() / 1000);
  const periodEndS = Math.floor(new Date(periodEnd).getTime() / 1000) + 86400;
  const productFigures = await getProductFigures(periodStartS, periodEndS);
  // Alerts raised in the period: every one counted here, the newest given to the model as examples.
  const { countAlertsInPeriod, closedAlertsDeletedAfter, renderAlertSection, departmentNote } = await import('@/lib/reports/alert-section');
  const alerts = await getAlerts({ department, from: periodStartS, until: periodEndS });
  const alertCounts = await countAlertsInPeriod(periodStartS, periodEndS, department);
  const deleted = await closedAlertsDeletedAfter(periodStartS, periodEndS);
  const fig = (id: string) => productFigures.find(p => p.id === id);
  const openaiPresent = productFigures.some(p => p.vendor === 'openai');
  // ChatGPT and Codex hidden (the OpenAI panel): the report reads as Claude-only.
  const openaiVisible = await (await import('@/lib/sources/openai-visibility')).openaiShown();
  const claudeOnly = sql.raw(vendorClause('claude'));
  const { getConfigValue } = await import('@/lib/config');
  const openaiLastSyncAt = parseInt(await getConfigValue('openaiLastSyncAt') || '0', 10) || 0;
  let openaiSyncErrors = 0;
  try { openaiSyncErrors = (JSON.parse(await getConfigValue('openaiLastSyncStats') || '{}').errors ?? []).length; } catch { /* no stats yet */ }

  const captureLabel = (surface: 'cowork' | 'code'): string => {
    if (otelPath) return 'OTLP push (OpenTelemetry collector → this hub)';
    return `Not configured: no ${surface} telemetry has arrived`;
  };

  // Chat is the one surface where the source is recorded per row.
  let chatSources: string[] = [];
  try {
    const chatSourceRows = await dbClient
      .selectDistinct({ source: schema.coworkMessages.source })
      .from(schema.coworkMessages)
      .where(eq(schema.coworkMessages.surface, 'chat'));
    chatSources = chatSourceRows.map(r => r.source).filter(Boolean);
  } catch { /* table may not exist */ }
  const chatCaptureLabel = chatSources.length === 0
    ? 'Not configured: no Chat prompts have been captured'
    : chatSources
        .map(s => (s === 'compliance' ? 'Anthropic Compliance API' : s === 'agent' ? 'Retired local agent (historic data only)' : s))
        .join(' + ');

  // Build tier-aware Cowork section
  let coworkSection: string;

  // hasCoworkContent/getRecentCoworkSessions
  // ChatGPT Work, from OpenAI's Compliance API, beside Claude Cowork (counted on its own, never as Cowork).
  const gptWork = fig('chatgpt_work');
  const chatgptWorkBlock = gptWork ? `

**ChatGPT Work** (OpenAI's Compliance API): prompts are stored as text; ChatGPT's replies as model, time and their first 50 words. Full replies are never kept.

- **ChatGPT Work prompts in this period:** ${gptWork.promptsInPeriod}
- **Flagged prompts in this period (PII/policy):** ${gptWork.flaggedInPeriod}${gptWork.flaggedInPeriod > 0 ? `\n\n**Action required:** ${gptWork.flaggedInPeriod} ChatGPT Work prompts were flagged for PII or policy concerns in this period. Review these in the Audit Log.` : ''}` : '';

  // Claude Cowork's rows only: ChatGPT Work, Claude Code and Claude Chat have their own lines.
  // Counts are for the report period; whether Cowork content exists at all decides the wording.
  const inPeriod = and(gte(schema.coworkMessages.occurred_at, periodStartS), lt(schema.coworkMessages.occurred_at, periodEndS));
  let claudeMessageCount = 0;
  let claudeMessagesInPeriod = 0;
  try {
    const rows = await dbClient
      .select({
        count: sql<number | string>`count(*)`,
        inPeriod: sql<number | string>`count(*) FILTER (WHERE ${inPeriod})`,
      })
      .from(schema.coworkMessages)
      // Claude Cowork only: Claude Chat and Claude Code have their own sections.
      .where(and(sql`${schema.coworkMessages.surface} IS DISTINCT FROM 'chat'`, sql`${schema.coworkMessages.surface} IS DISTINCT FROM 'code'`, claudeOnly));
    claudeMessageCount = Number(rows[0]?.count ?? 0);
    claudeMessagesInPeriod = Number(rows[0]?.inPeriod ?? 0);
  } catch { /* table might not exist */ }

  if (dataSources.coworkContent && await hasCoworkContent() && claudeMessageCount > 0) {
    const messageCount = claudeMessagesInPeriod;
    // ChatGPT conversations also have a cowork_sessions row: Claude's only here.
    const sessions = (await getRecentCoworkSessions(40)).filter(s => !s.id.startsWith('chatgpt:'));
    let flaggedCount = 0;
    try {
      const flaggedRows = await dbClient
        .select({ count: sql<number | string>`count(*)` })
        .from(schema.coworkMessages)
        .where(and(eq(schema.coworkMessages.flagged, 1), sql`${schema.coworkMessages.surface} IS DISTINCT FROM 'chat'`, sql`${schema.coworkMessages.surface} IS DISTINCT FROM 'code'`, claudeOnly, inPeriod));
      flaggedCount = Number(flaggedRows[0]?.count ?? 0);
    } catch { /* table might not exist */ }

    coworkSection = `## Cowork Audit Coverage

**Data source:** ${captureLabel('cowork')}
**Tier:** ${dataSources.mode === 'enterprise' ? 'Enterprise (telemetry + Anthropic APIs)' : 'Standard (telemetry only)'}

${otelPath
  ? 'Cowork activity reaches this Command Centre as OpenTelemetry data pushed from client machines. User prompts are captured as text; tool usage, session and file metadata are captured alongside them. The first 50 words of each reply are kept where the product sends them; full replies never are.'
  : 'No Cowork telemetry has arrived over OpenTelemetry. The stored messages came another way: Anthropic\'s Compliance API, or an earlier capture path that has been retired.'}

- **Cowork sessions captured (all time):** ${coworkSessions}
- **Cowork messages in this period:** ${messageCount}
- **Flagged messages in this period (PII/policy):** ${flaggedCount}
- **Recent sessions:** ${sessions.length > 0 ? sessions.slice(0, 5).map(s => `Session ${s.id.slice(0, 8)} (${s.model || 'unknown model'})`).join(', ') : 'None'}

${flaggedCount > 0 ? `**Action required:** ${flaggedCount} Cowork messages were flagged for PII or policy concerns in this period. Review these in the Audit Log.` : 'No policy flags detected in Cowork content during this period.'}${chatgptWorkBlock}`;
  } else {
    coworkSection = `## Cowork Audit Coverage

**Data source:** ${captureLabel('cowork')}. No Cowork prompt content captured yet
**Tier:** ${dataSources.mode === 'enterprise' ? 'Enterprise (telemetry + Anthropic APIs)' : 'Standard (telemetry only)'}

Cowork prompts reach this Command Centre from the client side over OpenTelemetry or, on Claude Enterprise, through Anthropic's Compliance API.
${otelPath
  ? 'Telemetry is arriving over OTLP but no Cowork prompt content has been recorded. That usually means no Cowork sessions have run since the collector was connected, or clients are exporting metrics without the logs pipeline that carries prompts.'
  : 'To capture Cowork activity, point clients at this hub over OTLP (see the OTel collector guide).'}

Cowork sessions seen in metadata (all time): ${coworkSessions}${chatgptWorkBlock}`;
  }

  // Build Code Audit section
  let codeSection: string;
  {
    // Claude Code's rows only; Codex (OpenAI's Compliance API) has its own lines.
    const weekAgoS = Math.floor(Date.now() / 1000) - 7 * 86400;
    let totalCodeMessages = 0;
    let codeEventCount7d = 0;
    let codeFlaggedCount = 0;
    try {
      const rows = await dbClient
        .select({
          total: sql<number | string>`count(*) FILTER (WHERE ${inPeriod})`,
          week: sql<number | string>`count(*) FILTER (WHERE ${schema.coworkMessages.occurred_at} >= ${weekAgoS})`,
          flagged: sql<number | string>`count(*) FILTER (WHERE ${schema.coworkMessages.flagged} = 1 AND ${inPeriod})`,
        })
        .from(schema.coworkMessages)
        .where(and(eq(schema.coworkMessages.surface, 'code'), claudeOnly));
      totalCodeMessages = Number(rows[0]?.total ?? 0);
      codeEventCount7d = Number(rows[0]?.week ?? 0);
      codeFlaggedCount = Number(rows[0]?.flagged ?? 0);
    } catch { /* table might not exist */ }
    const codex = fig('codex');
    const codeSource = otelPath
      ? `${captureLabel('code')}${codex ? '; Codex from OpenAI\'s Compliance API' : ''}`
      : codex ? 'Codex from OpenAI\'s Compliance API. No Claude Code telemetry has arrived' : captureLabel('code');

    codeSection = `## Code Audit

**Data source:** ${codeSource}

User prompts and tool-usage metadata are captured from Claude Code sessions${codex ? ', and Codex sessions from OpenAI\'s Compliance API' : ''}. The first 50 words of each reply are kept where the product sends them; full replies never are.

- **Claude Code events in this period:** ${totalCodeMessages}
- **Events in the last 7 days:** ${codeEventCount7d}
- **Flagged events in this period (PII/policy):** ${codeFlaggedCount}${codex ? `
- **Codex prompts in this period:** ${codex.promptsInPeriod} (${codex.last7} in the last 7 days)
- **Flagged Codex prompts in this period (PII/policy):** ${codex.flaggedInPeriod}` : ''}

${codeFlaggedCount + (codex?.flaggedInPeriod ?? 0) > 0 ? `**Action required:** ${codeFlaggedCount + (codex?.flaggedInPeriod ?? 0)} Code events were flagged for PII or policy concerns in this period${codex?.flaggedInPeriod ? ` (${codex.flaggedInPeriod} from Codex)` : ''}. Review these in the Audit Log.` : 'No policy flags detected in Code surface content during this period.'}`;
  }

  // Build Chat Audit section
  let chatSection: string;
  {
    // Claude Chat's prompts in the report period (surface 'chat').
    let chatMessageCount = 0;
    let chatFlagged = 0;
    try {
      const rows = await dbClient
        .select({
          count: sql<number | string>`count(*)`,
          flagged: sql<number | string>`count(*) FILTER (WHERE ${schema.coworkMessages.flagged} = 1)`,
        })
        .from(schema.coworkMessages)
        .where(and(eq(schema.coworkMessages.surface, 'chat'), inPeriod));
      chatMessageCount = Number(rows[0]?.count ?? 0);
      chatFlagged = Number(rows[0]?.flagged ?? 0);
    } catch { /* table might not exist */ }

    const gptChat = fig('chatgpt_chat');
    chatSection = `## Chat Audit

**Data source:** ${gptChat ? (chatSources.length > 0 ? `${chatCaptureLabel} (Claude Chat); OpenAI's Compliance API (ChatGPT Chat)` : `OpenAI's Compliance API (ChatGPT Chat). No Claude Chat prompts have been captured`) : chatCaptureLabel}

User prompts are stored as text. Claude Chat's replies are kept as metadata only: model, and artifact and generated-file counts and names.${gptChat ? ' For ChatGPT, the model, time and first 50 words of each reply are kept.' : ''} Full replies are never kept.

- **${gptChat ? 'Claude ' : ''}Chat prompts in this period:** ${chatMessageCount}
- **Flagged prompts in this period (PII/policy):** ${chatFlagged}${gptChat ? `
- **ChatGPT Chat prompts in this period:** ${gptChat.promptsInPeriod}
- **Flagged ChatGPT Chat prompts in this period (PII/policy):** ${gptChat.flaggedInPeriod}` : ''}

${chatFlagged + (gptChat?.flaggedInPeriod ?? 0) > 0 ? `**Action required:** ${chatFlagged + (gptChat?.flaggedInPeriod ?? 0)} Chat prompts were flagged for PII or policy concerns in this period${gptChat?.flaggedInPeriod ? ` (${gptChat.flaggedInPeriod} from ChatGPT Chat)` : ''}. Review these in the Audit Log.` : 'No policy flags detected in Chat prompts during this period.'}`;
  }

  // Build tier-aware data source summary
  const dataSourceSummary = `## Data Sources

| Source | Status | Coverage |
|--------|--------|----------|
| OTLP push (OpenTelemetry) | ${otelPath ? 'Active' : 'Not detected'} | The primary path for Claude Cowork and Claude Code: user prompts as text, plus tool, session and model metadata. The first 50 words of a reply are kept where the telemetry carries it. |
| Compliance API | ${chatSources.includes('compliance') ? 'Active' : dataSources.complianceApi ? 'Configured' : 'Not configured'} | Claude Chat prompts as text, with replies as metadata only; Claude Cowork and Claude Code sessions' prompts and the first 50 words of each reply; and the org-wide activity feed when it is on. Requires a Claude Enterprise plan. |
| Analytics API | ${dataSources.analyticsApi ? 'Configured' : 'Not configured'} | Org-wide per-user engagement snapshots (Enterprise only). |${(dataSources.openai && openaiVisible) || openaiPresent ? `
| OpenAI Compliance API | ${openaiSyncErrors > 0 ? 'Configured, last sync had errors' : openaiPresent ? 'Active' : 'Configured, no data yet'}${openaiLastSyncAt ? ` (last sync ${new Date(openaiLastSyncAt * 1000).toISOString().slice(0, 10)})` : ''} | ChatGPT Chat, ChatGPT Work and Codex prompts as text; the first 50 words of each reply, with its model and time; hourly costs and Codex turns. Requires ChatGPT Enterprise or Edu. |` : ''}`;

  // Build compliance sections (deterministic, code-generated). buildGdprSection
  // / buildComplianceGaps are now async — they call getChatFlaggedCount(),
  const gdprSection = include('gdpr') ? await buildGdprSection(periodStart, periodEnd) : '';
  const lgpdSection = include('lgpd') ? await buildLgpdSection(periodStart, periodEnd) : '';
  const euAiActSection = include('eu_ai_act') ? await buildEuAiActSection() : '';
  const iso27001Section = include('iso_27001') ? await buildIso27001Section(periodStart, periodEnd) : '';
  const iso42001Section = include('iso_42001') ? await buildIso42001Section(periodStart, periodEnd) : '';
  const complianceGaps = include('compliance_gaps') ? await buildComplianceGaps() : '';

  // Build prompt sections dynamically based on user selection
  const promptSections: string[] = [];
  let sectionNum = 0;

  if (include('executive_summary')) {
    promptSections.push(`${++sectionNum}. Executive summary (3 sentences maximum, including overall compliance posture)`);
  }
  if (include('data_sources')) {
    promptSections.push(`${++sectionNum}. The following data source summary (include EXACTLY as provided, do not modify):\n\n${dataSourceSummary}`);
  }
  if (include('usage')) {
    promptSections.push(`${++sectionNum}. Usage by product (${productFigures.map(p => p.label).join(', ') || 'none captured yet'}) with week-on-week change, using the "Product usage" figures in the data. Report only those products; never estimate a product that is not listed`);
  }
  if (include('adoption')) {
    promptSections.push(`${++sectionNum}. Adoption status: people active per product (from "Product usage") and seats active vs total from the Analytics snapshots where present, by department if available`);
  }
  if (include('gdpr')) {
    promptSections.push(`${++sectionNum}. The following GDPR compliance section (include EXACTLY as provided, do not modify):\n\n${gdprSection}\n\nThen write 2-3 sentences interpreting the GDPR evidence above.`);
  }
  if (include('lgpd')) {
    promptSections.push(`${++sectionNum}. The following LGPD compliance section (include EXACTLY as provided, do not modify):\n\n${lgpdSection}\n\nThen write 2-3 sentences interpreting the LGPD evidence above.`);
  }
  if (include('eu_ai_act')) {
    promptSections.push(`${++sectionNum}. The following EU AI Act section (include EXACTLY as provided, do not modify):\n\n${euAiActSection}\n\nThen write 2-3 sentences interpreting the EU AI Act evidence above.`);
  }
  if (include('iso_27001')) {
    promptSections.push(`${++sectionNum}. The following ISO 27001 section (include EXACTLY as provided, do not modify):\n\n${iso27001Section}\n\nThen write 2-3 sentences interpreting the ISO 27001 evidence above.`);
  }
  if (include('iso_42001')) {
    promptSections.push(`${++sectionNum}. The following ISO/IEC 42001:2023 section (include EXACTLY as provided, do not modify):\n\n${iso42001Section}\n\nThen write 2-3 sentences interpreting the ISO 42001 evidence above.`);
  }
  if (include('alerts')) {
    promptSections.push(`${++sectionNum}. The following alerts summary (include EXACTLY as provided, do not modify; do not restate, round, or recalculate any number in it):\n\n${renderAlertSection(alertCounts, periodStart, periodEnd, { department, deleted })}${alertCounts.total > 0 ? '\n\nThen describe up to five of the alerts in the data as examples, without counting them.' : ''}`);
  }
  // Analytics sections. Each is deterministic markdown built in lib/reports/*,
  // injected verbatim — the model must not restate or recompute any figure.
  const VERBATIM = 'include EXACTLY as provided, do not modify; do not restate, round, or recalculate any number in it';

  if (include('finops')) {
    const { buildFinopsSection } = await import('@/lib/reports/finops-sections');
    const finopsSection = await buildFinopsSection(periodStart, periodEnd);
    promptSections.push(`${++sectionNum}. The following Cost & Chargeback section (${VERBATIM}):\n\n${finopsSection}`);
  }
  if (include('spend_review')) {
    const { buildSpendReviewSection } = await import('@/lib/reports/spend-review-sections');
    const spendReviewSection = await buildSpendReviewSection(periodStart, periodEnd);
    promptSections.push(`${++sectionNum}. The following Spend Review section (${VERBATIM}):\n\n${spendReviewSection}`);
  }
  if (include('code_pulse')) {
    const { buildCodePulseSection } = await import('@/lib/reports/code-pulse-sections');
    const codePulseSection = await buildCodePulseSection();
    promptSections.push(`${++sectionNum}. The following Developer Pulse section (${VERBATIM}):\n\n${codePulseSection}`);
  }
  if (include('cowork_pulse')) {
    const { buildCoworkPulseSection } = await import('@/lib/reports/cowork-pulse-sections');
    const coworkPulseSection = await buildCoworkPulseSection(periodStart, periodEnd);
    promptSections.push(`${++sectionNum}. The following Work Pulse section (${VERBATIM}):\n\n${coworkPulseSection}`);
  }
  if (include('sc_board')) {
    const { buildScBoardSection } = await import('@/lib/reports/library-sections');
    const scBoardSection = await buildScBoardSection(periodStart, periodEnd);
    promptSections.push(`${++sectionNum}. The following Skills & Connectors section (${VERBATIM}):\n\n${scBoardSection}`);
  }
  if (include('use_cases')) {
    const { buildUseCasesSection } = await import('@/lib/reports/usecases-sections');
    const useCasesSection = await buildUseCasesSection();
    promptSections.push(`${++sectionNum}. The following Use Cases section (${VERBATIM}):\n\n${useCasesSection}`);
  }
  if (include('human_time')) {
    const { buildHumanTimeSection } = await import('@/lib/reports/human-time-sections');
    const humanTimeSection = await buildHumanTimeSection(periodStart, periodEnd);
    promptSections.push(`${++sectionNum}. The following Human time vs AI time section (${VERBATIM}):\n\n${humanTimeSection}`);
  }
  if (include('cowork_audit')) {
    promptSections.push(`${++sectionNum}. The following Cowork audit section (include EXACTLY as provided, do not modify):\n\n${coworkSection}`);
  }
  if (include('cowork_activity')) {
    const { getCoworkProjectStats, getCoworkTopFiles } = await import('@/lib/db/queries');
    const periodStartUnix = Math.floor(new Date(periodStart).getTime() / 1000);
    const projectStats = await getCoworkProjectStats(periodStartUnix);
    const topFiles = await getCoworkTopFiles(periodStartUnix, 15);

    const coworkActivitySection = `## Cowork Activity

### Projects in Use
${projectStats.length > 0
  ? projectStats.map(p => `- **${p.project_name}**: ${p.session_count} sessions, ${p.user_count} users`).join('\n')
  : 'No project data available for this period.'}

### Most Accessed Files
${topFiles.length > 0
  ? topFiles.map(f => `- \`${f.file_path}\`: accessed in ${f.session_count} sessions`).join('\n')
  : 'No file access data available for this period.'}`;

    promptSections.push(`${++sectionNum}. The following Cowork activity section (include EXACTLY as provided, do not modify):\n\n${coworkActivitySection}`);
  }
  if (include('code_audit')) {
    promptSections.push(`${++sectionNum}. The following Code audit section (include EXACTLY as provided, do not modify):\n\n${codeSection}`);
  }
  if (include('chat_audit')) {
    promptSections.push(`${++sectionNum}. The following Chat audit section (include EXACTLY as provided, do not modify):\n\n${chatSection}`);
  }
  if (include('compliance_gaps')) {
    promptSections.push(`${++sectionNum}. The following compliance gaps section (include EXACTLY as provided, do not modify):\n\n${complianceGaps}`);
  }
  if (include('recommendations')) {
    promptSections.push(`${++sectionNum}. Recommended actions for next period, referencing specific regulatory obligations\n    (e.g. "GDPR Art. 35", "EU AI Act Art. 50", "ISO 27001 A.5.24") where applicable.`);
  }

  // Each alert from a prompt names its product (an intent alert's evidence
  // records only the stored surface, which is 'cowork' for ChatGPT too).
  // A report can be opened by people who may not see what one person spent.
  const topAlerts = alerts.slice(0, 20).map(withoutSpendAmounts);
  const alertMessageIds = topAlerts.flatMap(a => {
    try { const id = JSON.parse(String(a.raw_evidence ?? '{}')).message_id; return typeof id === 'string' ? [id] : []; } catch { return []; }
  });
  const alertProducts = await productsForMessages(alertMessageIds);
  const labelledAlerts = topAlerts.map(a => {
    let product: string | undefined;
    try { const id = JSON.parse(String(a.raw_evidence ?? '{}')).message_id; if (typeof id === 'string') product = alertProducts.get(id); } catch { /* not JSON */ }
    return product ? { ...a, product } : a;
  });

  // Product usage figures and alerts go to the model only for the sections that write from them.
  const usesAlerts = ['executive_summary', 'alerts', 'recommendations'].some(include);
  const alertsData = usesAlerts ? `\n\nAlerts from the report period still on record (counted by Command Centre: the only alert totals to use; closed alerts may have been deleted, so never say how many there were in all, or that there were none):\n${JSON.stringify(alertCounts)}\n\nAlerts (examples: the newest ${labelledAlerts.length} raised in the period, never a total):\n${JSON.stringify(labelledAlerts, null, 2)}` : '';
  const usesProductFigures = ['executive_summary', 'usage', 'adoption', 'recommendations'].some(include);
  const productUsageData = usesProductFigures
    ? `Product usage (measured by Command Centre: prompts and people per product; last 7 days, the 7 days before, and the report period):\n${JSON.stringify(productFigures.map(p => ({ product: p.label, prompts_last_7_days: p.last7, prompts_previous_7_days: p.prior7, people_last_7_days: p.peopleLast7, prompts_in_period: p.promptsInPeriod, people_in_period: p.peopleInPeriod })), null, 2)}\n\n`
    : '';

  const client = await getClient();
  const coreModel = await getCoreAiModel();
  const message = await queueAiCall(() => client.messages.create(withThinkingOff({
    model: coreModel,
    max_tokens: 12288,
    system: `You are writing a governance and compliance report for a UK organisation using AI assistants: ${openaiPresent ? 'Claude (Claude Chat, Claude Cowork, Claude Code) and OpenAI (ChatGPT Chat, ChatGPT Work, Codex)' : 'Claude (Claude Chat, Claude Cowork, Claude Code)'}.
Name each product as it is named in the data and the sections; never count an OpenAI product's activity under a Claude product's name, or the other way round. Each alert carries a "product" field where it came from a prompt.
Write in formal but accessible British English. Use markdown formatting. NEVER use em dashes or en dashes; use commas, colons, semicolons, or full stops instead.

Context (for your reference, do not state this directly in the report opening): the deployment tier is "${dataSources.mode}". Use this to inform your analysis but do not open the report by describing the deployment mode.

${include('executive_summary') ? 'Start the executive summary with the overall compliance posture and key findings, not with a description of the deployment setup.\n' : ''}
IMPORTANT: Use measured, proportionate language when describing security alerts and flagged activity.
- Alerts represent flagged activity awaiting review, NOT confirmed incidents or breaches.
- Say "flagged for review" or "identified for investigation", not "attempts at" or "incidents of".
- Say "activity matching exfiltration patterns" not "data exfiltration attempts".
- Say "requests that may indicate policy concerns" not "policy violations".
- Only use definitive language ("confirmed", "breach", "violation") if the alert has been explicitly marked as confirmed.
- The tone should be informative and actionable, not alarmist. This is a governance report, not a breach notification.

The report MUST include these sections in this order, and no others: no added introduction, findings, observations or conclusion sections.

${promptSections.join('\n\n')}

Report period: ${periodStart} to ${periodEnd}`,
    messages: [
      {
        role: 'user',
        content: `Generate the governance report using this data:\n\n<report-data>\n${productUsageData}Analytics (Anthropic Analytics API, Claude only):\n${JSON.stringify(snapshots.slice(0, 50), null, 2)}${alertsData}\n</report-data>`,
      },
    ],
  }), { timeout: LONG_AI_CALL_TIMEOUT_MS })); // long output: up to 12,288 tokens

  const reportMd = extractText(message);
  return (department ? departmentNote(department, usesAlerts) : '') + reportMd;
}
