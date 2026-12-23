// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

// A structural test. Asserting the shape of the call site is the only way to
// pin "no model call inside ingest" without standing up a full OTel pipeline
// and timing it, and a timing test would be flaky.
describe('security checks never hold up ingest', () => {
  for (const f of ['lib/otel/cowork-receiver.ts', 'lib/otel/code-receiver.ts', 'lib/otel/office-receiver.ts']) {
    it(`${f} saves its checks with the prompt and starts them without waiting`, () => {
      const src = readFileSync(f, 'utf8');
      expect(src).toMatch(/await saveAlertCheck\(tx, check\)/);
      expect(src).toMatch(/startAlertChecks\(\)/);
      expect(src).not.toMatch(/await\s+(startAlertChecks|makeAlertChecks|createPiiAlertsWithDedup|createIntentAlerts)/);
    });
  }
});
