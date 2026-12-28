// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createTestDatabase } from './helpers/db';
import type { TestSql } from './helpers/sql';

describe('Risk scoring configuration', () => {
  let cleanup: () => Promise<void>;
  let sql: TestSql;

  beforeAll(async () => {
    const ctx = await createTestDatabase();
    cleanup = ctx.cleanup;
    sql = ctx.sql;
  });

  afterAll(async () => cleanup?.());

  describe('buildAnomalySystemPrompt', () => {
    it('interpolates default threshold values', async () => {
      vi.resetModules();
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      const prompt = await buildAnomalySystemPrompt();

      // Default values should appear in prompt
      expect(prompt).toContain('codex_tokens_times_usual is 3 or more');
      expect(prompt).toContain('anomaly, policy, adoption, risk');
    });

    it('uses custom thresholds from config', async () => {
      vi.resetModules();
      const { saveConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      await saveConfig({ riskTokenMultiplier: '5' });

      const prompt = await buildAnomalySystemPrompt();

      expect(prompt).toContain('codex_tokens_times_usual is 5 or more');
    });

    it('applies conservative sensitivity multiplier', async () => {
      vi.resetModules();
      const { saveConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      await saveConfig({
        riskTokenMultiplier: '4',
        riskSensitivity: 'conservative',
      });

      const prompt = await buildAnomalySystemPrompt();

      // 4 * 1.5 = 6
      expect(prompt).toContain('codex_tokens_times_usual is 6 or more');
    });

    it('applies aggressive sensitivity multiplier', async () => {
      vi.resetModules();
      const { saveConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      await saveConfig({
        riskTokenMultiplier: '5',
        riskSensitivity: 'aggressive',
      });

      const prompt = await buildAnomalySystemPrompt();

      // 5 * 0.6 = 3
      expect(prompt).toContain('codex_tokens_times_usual is 3 or more');
    });

    it('ignores the file and inactivity limits an earlier version saved', async () => {
      await sql.run("INSERT INTO config (key, value) VALUES ('risk_file_access_limit', '77'), ('risk_inactivity_days', '33') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
      vi.resetModules();
      const { getAllConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      expect(await getAllConfig()).not.toHaveProperty('riskFileAccessLimit');
      const prompt = await buildAnomalySystemPrompt();
      expect(prompt).toContain('codex_tokens_times_usual');
      expect(prompt).not.toContain('average in a single session');
      expect(prompt).not.toMatch(/77|33|inactive for|files in a single session/);
    });

    it('restricts enabled alert types in prompt', async () => {
      vi.resetModules();
      const { saveConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      await saveConfig({
        riskAlertAnomalyEnabled: 'true',
        riskAlertPolicyEnabled: 'false',
        riskAlertAdoptionEnabled: 'false',
        riskAlertRiskEnabled: 'true',
      });

      const prompt = await buildAnomalySystemPrompt();

      expect(prompt).toContain('ENABLED ALERT TYPES: Only generate alerts of these types: anomaly, risk.');
      // The enabled types line should not include policy or adoption
      const enabledLine = prompt.split('\n').find(l => l.includes('ENABLED ALERT TYPES'));
      expect(enabledLine).not.toContain('policy');
      expect(enabledLine).not.toContain('adoption');
    });

    it('uses custom severity descriptions', async () => {
      vi.resetModules();
      const { saveConfig } = await import('@/lib/config');
      const { buildAnomalySystemPrompt } = await import('@/lib/anthropic/ai');

      await saveConfig({
        riskSeverityLowDesc: 'Custom low description',
        riskSeverityCriticalDesc: 'Custom critical description',
      });

      const prompt = await buildAnomalySystemPrompt();

      expect(prompt).toContain('Custom low description');
      expect(prompt).toContain('Custom critical description');
    });
  });

  describe('Config validation', () => {
    it('getAllConfig returns correct defaults for risk keys', async () => {
      vi.resetModules();
      // Clear any previously saved risk config
      await sql.run("DELETE FROM config WHERE key LIKE 'risk_%'");

      vi.resetModules();
      const { getAllConfig } = await import('@/lib/config');
      const config = await getAllConfig();

      expect(config.riskTokenMultiplier).toBe(3);
      expect(config.riskSensitivity).toBe('balanced');
      expect(config.riskAlertAnomalyEnabled).toBe(true);
      expect(config.riskAlertPolicyEnabled).toBe(true);
      expect(config.riskAlertAdoptionEnabled).toBe(true);
      expect(config.riskAlertRiskEnabled).toBe(true);
    });

    it('persists and retrieves custom risk values', async () => {
      vi.resetModules();
      const { saveConfig, getAllConfig } = await import('@/lib/config');

      await saveConfig({
        riskTokenMultiplier: '7',
        riskSensitivity: 'aggressive',
        riskAlertPolicyEnabled: 'false',
      });

      const config = await getAllConfig();
      expect(config.riskTokenMultiplier).toBe(7);
      expect(config.riskSensitivity).toBe('aggressive');
      expect(config.riskAlertPolicyEnabled).toBe(false);
    });
  });
});
