// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Runs the anomaly detector and saves the alerts it raises.
import { withThinkingOff } from '@/lib/anthropic/thinking';
import { v4 as uuidv4 } from 'uuid';
import { getTypedClient } from '@/lib/db/client';
import { schema } from '@/lib/db/schema';
import { getAllConfig, getConfigValue, setConfigValue } from '@/lib/config';
import { extractText, stripCodeFences } from '@/lib/anthropic/constants';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { queueAiCall } from '@/lib/ingestion/scheduler';
import { getClient } from '@/lib/anthropic/ai/client';
import { formatDataForAnalysis, summariseSnapshots } from '@/lib/anthropic/ai/anomaly-data';
import { buildAnomalySystemPrompt } from '@/lib/anthropic/ai/anomaly-prompt';
import { replaceUserIdsWithNames } from '@/lib/alerts/person-label';
import { getOpenAiActivityByPerson } from '@/lib/openai/activity-by-person';
import {
  getRecentComplianceEvents,
  getRecentOtelEvents,
  getRecentCoworkMessages,
  getRecentChatMessages,
  getSnapshotsForPeriod,
  insertAlert,
  hasRecentAlertForUserAndType,
} from '@/lib/db/queries';

export interface AnomalyAlert {
  alert_type: 'anomaly' | 'policy' | 'adoption' | 'risk';
  severity: 'low' | 'medium' | 'high' | 'critical';
  user_id: string;
  title: string;
  explanation: string;
  evidence: Record<string, unknown>;
}

export async function runAnomalyDetection(): Promise<AnomalyAlert[]> {
  // ── Early exit if all alert types are disabled ──
  const config = await getAllConfig();
  const anyEnabled = config.riskAlertAnomalyEnabled || config.riskAlertPolicyEnabled ||
                     config.riskAlertAdoptionEnabled || config.riskAlertRiskEnabled;
  if (!anyEnabled) return [];

  // ── Watermark: only events since this check last finished ──
  // Its own time, never an alert's: another check's alert says nothing about what this one has read.
  const startedS = Math.floor(Date.now() / 1000);
  const watermark = parseInt(await getConfigValue('anomalyDetectionCheckedTo') || '', 10) || startedS - 86400;
  const checked = () => setConfigValue('anomalyDetectionCheckedTo', String(startedS - 1)); // what arrives later in this same second is read next time

  // By when each event reached Command Centre: one that arrives late through a sync is still read.
  const complianceEvents = await getRecentComplianceEvents(100, watermark);
  const otelEvents = await getRecentOtelEvents(100, watermark);
  // Anthropic's daily figures arrive a day or more late, so the last two days are read again.
  const snapshotsFrom = new Date((watermark - 2 * 86400) * 1000).toISOString().split('T')[0];
  const week = await getSnapshotsForPeriod(7);
  const snapshots = week.some(s => s.snapshot_date >= snapshotsFrom) ? summariseSnapshots(week) : null;
  const coworkMessages = await getRecentCoworkMessages(100, watermark);
  const chatMessages = await getRecentChatMessages(50, watermark);
  // Each person's OpenAI tokens and reply counts (numbers only, no text): the
  // token figures the detector lacked for Codex and ChatGPT. Sent whole (the
  // 24-hour and 7-day figures are what make a spike readable), and counted as
  // new data only when someone was active since the watermark.
  const openAiActivity = await getOpenAiActivityByPerson();
  const openAiNew = openAiActivity.some(a => a.last_at > watermark);

  if (complianceEvents.length === 0 && otelEvents.length === 0 && !snapshots
      && coworkMessages.length === 0 && chatMessages.length === 0 && !openAiNew) {
    await checked();
    return [];
  }

  const dataPayload = formatDataForAnalysis(complianceEvents, otelEvents, snapshots, coworkMessages, chatMessages, openAiActivity);

  const client = await getClient();
  const anomalySystemPrompt = await buildAnomalySystemPrompt();
  const coreModel = await getCoreAiModel();
  const ask = () => queueAiCall(() => client.messages.create(withThinkingOff({
    model: coreModel,
    max_tokens: 8192, // room for the 20 alerts it may return
    system: anomalySystemPrompt,
    messages: [
      {
        role: 'user',
        content: `Analyse the following usage data and identify any genuine anomalies or concerns.\n\n<usage-data>\n${dataPayload}\n</usage-data>`,
      },
    ],
  })));

  // A failure that would come back the same with the same data moves the time on before it is
  // reported, so it is recorded once and tomorrow's run reads new activity. Any other (network, rate
  // limit, a setting to put right) leaves the time where it was, and the same activity is tried again.
  const giveUp = async (why: string, cause?: unknown): Promise<never> => {
    await checked();
    throw new Error(`The daily AI check failed: ${why}. The activity since the check before it was not checked.`, { cause });
  };
  let rawAlerts: AnomalyAlert[] | null = null;
  let why = '';
  for (let attempt = 0; attempt < 2 && rawAlerts === null; attempt++) {
    let message: Awaited<ReturnType<typeof ask>>;
    try {
      message = await ask();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      if (status === 413 || (err instanceof Error && /too long/i.test(err.message))) return giveUp('the request was too long for Claude', err);
      throw err;
    }
    if (message.stop_reason === 'refusal') return giveUp('Claude declined to answer');
    if (message.stop_reason === 'max_tokens') why = "Claude's reply was cut off for length";
    else {
      rawAlerts = parseAlertResponse(extractText(message));
      why = "Claude's reply could not be read";
    }
  }
  if (rawAlerts === null) return giveUp(`${why}, twice`);

  // ── Belt-and-braces: filter by enabled alert types (LLM may ignore prompt instructions) ──
  const enabledTypes = new Set<string>();
  if (config.riskAlertAnomalyEnabled) enabledTypes.add('anomaly');
  if (config.riskAlertPolicyEnabled) enabledTypes.add('policy');
  if (config.riskAlertAdoptionEnabled) enabledTypes.add('adoption');
  if (config.riskAlertRiskEnabled) enabledTypes.add('risk');
  const alerts = rawAlerts.filter(a => enabledTypes.has(a.alert_type));

  // Every user id the model was shown, for replacing ids it writes into text.
  const dataUserIds = new Set<string>(
    [...complianceEvents, ...otelEvents, ...(snapshots?.changed ?? []), ...coworkMessages, ...chatMessages, ...openAiActivity]
      .map(r => (r as { user_id?: string | null }).user_id)
      .filter((x): x is string => !!x),
  );

  // ── Dedup on insert: skip if an open alert already exists for same user + type ──
  const persisted: AnomalyAlert[] = [];
  for (const alert of alerts) {
    const userId = alert.user_id || null;
    if (await hasRecentAlertForUserAndType(userId, alert.alert_type)) {
      console.log(`[AI] Skipping duplicate alert: ${alert.alert_type} for ${userId ?? 'unknown'}`);
      continue;
    }

    // FK guard: ensure user exists before inserting alert (OTel users may not have entries yet)
    if (userId) {
      const dbClient = await getTypedClient();
      const nowS = Math.floor(Date.now() / 1000); // app clock
      await dbClient
        .insert(schema.users)
        .values({ id: userId, email: `${userId}@anomaly-placeholder`, first_seen_at: nowS, last_seen_at: nowS })
        .onConflictDoNothing();
    }

    // The model only sees ids, and the Slack sweep sends stored text as it is,
    // so any id it wrote despite the prompt is replaced with the person's name.
    const knownIds = [userId, ...dataUserIds].filter((x): x is string => !!x);
    const title = await replaceUserIdsWithNames(alert.title, knownIds);
    const explanation = await replaceUserIdsWithNames(alert.explanation, knownIds);

    await insertAlert({
      id: uuidv4(),
      user_id: userId,
      alert_type: alert.alert_type,
      severity: alert.severity,
      title,
      explanation,
      raw_evidence: JSON.stringify(alert.evidence),
    });
    persisted.push(alert);
  }

  await checked();
  return persisted;
}

/** The alerts in the reply, or null when it cannot be read. */
function parseAlertResponse(text: string): AnomalyAlert[] | null {
  try {
    const parsed = JSON.parse(stripCodeFences(text));

    if (Array.isArray(parsed)) {
      return parsed.filter(isValidAlert);
    }

    // Single alert object
    if (isValidAlert(parsed)) {
      return [parsed];
    }

    return [];
  } catch {
    console.error(`[AI] Failed to parse anomaly response (${text.length} characters)`);
    return null;
  }
}

function isValidAlert(obj: unknown): obj is AnomalyAlert {
  if (!obj || typeof obj !== 'object') return false;
  const a = obj as Record<string, unknown>;
  return (
    typeof a.alert_type === 'string' &&
    typeof a.severity === 'string' &&
    typeof a.title === 'string' &&
    typeof a.explanation === 'string'
  );
}
