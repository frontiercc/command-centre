// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
import { describe, it, expect } from 'vitest';
import { csvCell } from '@/lib/csv';

describe('csvCell', () => {
  it('marks text a spreadsheet would run as a formula, and leaves numbers alone', () => {
    expect(['=1+1', '+cmd', '-2+3', '@SUM(A1)', '\tx', ' =1+1'].map(csvCell)).toEqual(["'=1+1", "'+cmd", "'-2+3", "'@SUM(A1)", "'\tx", "' =1+1"]);
    expect([-3.5, '+7', 0, 'plain', null, undefined].map(csvCell)).toEqual(['-3.5', '+7', '0', 'plain', '', '']);
  });
  it('quotes commas, quotes and line breaks', () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell('=HYPERLINK("x","y")')).toBe('"\'=HYPERLINK(""x"",""y"")"');
  });
});
