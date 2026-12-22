// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Adoption coaching: nudges the model writes from the last 30 days of usage.
import { withThinkingOff } from '@/lib/anthropic/thinking';
import { extractText, stripCodeFences } from '@/lib/anthropic/constants';
import { getCoreAiModel } from '@/lib/anthropic/model';
import { queueAiCall } from '@/lib/ingestion/scheduler';
import { getClient } from '@/lib/anthropic/ai/client';
import { getSnapshotsForPeriod } from '@/lib/db/queries';

const ADOPTION_SYSTEM_PROMPT = `You are an AI adoption specialist reviewing Claude usage data for a UK enterprise organisation.
The organisation has deployed Chat, Code, and Cowork.

WRITING STYLE: Use British English spelling throughout (e.g. organisation, behaviour, categorise). Use British punctuation. NEVER use em dashes or en dashes; use commas, colons, semicolons, or full stops instead.

Given the following usage data per user over 30 days:

Identify:
1. Users showing shallow engagement (only Chat, never Code or Cowork) who work in roles likely to benefit from the other surfaces
2. Users who onboarded more than 14 days ago but have fewer than 5 conversations total
3. Users who use Claude Code heavily but have never used Cowork (likely candidates for Cowork adoption)
4. Users whose activity has declined significantly in the past week, who may need support or re-engagement
5. Teams with adoption rates below 20% of their members

For each, generate a specific, actionable nudge. Be concrete. "Try the Sales plugin in Cowork for your next call prep" is useful. "Explore more features" is not.

Return as JSON array of nudge objects:
{
  "user_id": "...",
  "nudge_type": "activate" | "deepen" | "expand_surface",
  "message": "...",
  "recommended_action": "..."
}

IMPORTANT: Return ONLY a valid JSON array. No markdown, no code fences.`;

export interface AdoptionNudge {
  user_id: string;
  nudge_type: 'activate' | 'deepen' | 'expand_surface';
  message: string;
  recommended_action: string;
}

export async function generateAdoptionInsights(): Promise<AdoptionNudge[]> {
  // getSnapshotsForPeriod is now async (converted in queries.ts) — await first.
  const snapshots = await getSnapshotsForPeriod(30);
  if (snapshots.length === 0) return [];

  const client = await getClient();
  const coreModel = await getCoreAiModel();
  const message = await queueAiCall(() => client.messages.create(withThinkingOff({
    model: coreModel,
    max_tokens: 4096,
    system: ADOPTION_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: `Analyse the following 30-day usage data and generate adoption nudges.\n\n<usage-data>\n${JSON.stringify(snapshots, null, 2)}\n</usage-data>`,
      },
    ],
  })));

  const responseText = extractText(message);

  try {
    const parsed = JSON.parse(stripCodeFences(responseText));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    console.error('[AI] Failed to parse adoption response');
    return [];
  }
}
