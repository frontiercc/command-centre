// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// The Anthropic client for the calls in this folder.
import type Anthropic from '@anthropic-ai/sdk';
import { createAnthropicClient } from '@/lib/anthropic/client';
import { getClaudeCredential } from '@/lib/anthropic/credential';

export async function getClient(): Promise<Anthropic> {
  const apiKey = await getClaudeCredential();
  if (!apiKey) throw new Error('No AI API key configured');
  return createAnthropicClient(apiKey);
}
