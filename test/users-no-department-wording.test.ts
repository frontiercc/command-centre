// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Someone with no department sees only their own work (or, as a Manager, nobody else's prompts), so the Users
// table must never say or suggest they see every department.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('Admin > Access & Keys, a person with no department', () => {
  const page = readFileSync('components/admin/security/UsersPanel.tsx', 'utf8');
  it('reads Not set, never All or all departments', () => {
    expect(page).toContain('>Not set</span>');
    expect(page).not.toMatch(/>All<|all departments|No restriction|Department restriction/i);
  });
  it('says what having no department means', () => {
    // The words are in lib/auth/department-access.ts (test/people-access-wording.test.ts).
    expect(page).toContain('departmentAccessNote(');
  });
});
