// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Anomaly detection, adoption coaching and the governance report: the public entry.
// The parts are in lib/anthropic/ai/.
export { generateAdoptionInsights, type AdoptionNudge } from '@/lib/anthropic/ai/adoption';
export { runAnomalyDetection, type AnomalyAlert } from '@/lib/anthropic/ai/anomaly-detection';
export { acceptableUsePolicySection, buildAnomalySystemPrompt } from '@/lib/anthropic/ai/anomaly-prompt';
export { generateGovernanceReport } from '@/lib/anthropic/ai/governance-report';

export interface PolicyTriageResult {
  assessment: 'violation' | 'review' | 'false_positive';
  confidence: 'high' | 'medium' | 'low';
  reasoning: string;
  recommended_action: string;
}
