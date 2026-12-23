// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// An alert's evidence never holds half an emoji, which PostgreSQL refuses.
import { it, expect } from 'vitest';
import { cutWhole } from '@/lib/alerts/pii-alerts';

it('cuts on a whole character and drops stray halves', () => {
  expect(cutWhole('a'.repeat(199) + '😀 tail', 200)).toBe('a'.repeat(199));
  expect(cutWhole('a'.repeat(198) + '😀 tail', 200)).toBe('a'.repeat(198) + '😀');
  expect(cutWhole('x\uD83D y\uDE00 😀', 200)).toBe('x y 😀');
});
