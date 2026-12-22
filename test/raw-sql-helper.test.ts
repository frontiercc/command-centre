// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Raw SQL goes through lib/db/raw.ts: no other file describes the client's execute() for itself.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '..');
const files = ['lib', 'app'].flatMap(dir => (readdirSync(path.join(root, dir), { recursive: true }) as string[])
  .filter(f => /\.tsx?$/.test(f)).map(f => `${dir}/${f.split(path.sep).join('/')}`));

describe('raw SQL', () => {
  it('has one cast of the client, in lib/db/raw.ts', () => {
    expect(files.length).toBeGreaterThan(500);
    const own = files.filter(f => f !== 'lib/db/raw.ts' && /\bexecute\??: \(|RawFacade/.test(readFileSync(path.join(root, f), 'utf8')));
    expect(own).toEqual([]);
  });
});
