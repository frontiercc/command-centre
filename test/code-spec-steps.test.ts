// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Spec-driven work, recognised from commands and file names (lib/pulse/code/spec-steps.ts).
import { describe, it, expect } from 'vitest';
import {
  buildSpecFeatures, filePathOf, patchPaths, specSignFromPath, specSignFromPrompt, specSignFromSkill, specSignsFromTool, type SpecStepRow,
} from '@/lib/pulse/code/spec-steps';

const step = (s: { approach: string; step: string; feature: string | null } | null) => (s ? `${s.approach} ${s.step}${s.feature ? ` ${s.feature}` : ''}` : null);

describe('commands', () => {
  it.each([
    ['/speckit-specify Build a photo organiser', 'spec-kit spec'], ['/speckit.specify Build it', 'spec-kit spec'], ['/speckit-plan Use Vite', 'spec-kit plan'],
    ['/speckit-tasks', 'spec-kit tasks'], ['$speckit-implement', 'spec-kit build'],
    ['/opsx:propose add-dark-mode', 'openspec tasks add-dark-mode'], ['/openspec-propose add-dark-mode', 'openspec tasks add-dark-mode'], ['$openspec-propose dark mode please', 'openspec tasks'],
    ['/openspec-apply-change', 'openspec build'], ['/opsx:new', 'openspec spec'], ['/openspec:proposal Add dark mode', 'openspec tasks'], ['/openspec:apply', 'openspec build'],
    ['/kiro-spec-design photo-albums -y', 'kiro plan photo-albums'], ['/kiro:spec-tasks photo-albums', 'kiro tasks photo-albums'], ['/kiro-impl photo-albums', 'kiro build photo-albums'],
    ['/bmad-create-prd', 'bmad spec'], ['/bmad-bmm-create-architecture', 'bmad plan'], ['/bmad-dev-story', 'bmad build'],
    ['/my-plugin:speckit-plan', 'spec-kit plan'], ['  /speckit-tasks  \nmore', 'spec-kit tasks'],
  ])('%s', (prompt, expected) => expect(step(specSignFromPrompt(prompt))).toBe(expected));

  it('takes a folder name only from commands that are given one, so one feature is not counted twice', () => {
    expect(step(specSignFromPrompt('/speckit-specify photo-albums'))).toBe('spec-kit spec');
    expect(step(specSignFromPrompt('/speckit-plan use-vite'))).toBe('spec-kit plan');
    expect(step(specSignFromPrompt('/kiro-spec-init photo-albums'))).toBe('kiro spec');
  });

  it('leaves everything else alone', () => {
    for (const p of ['Write a spec for the login page', '/plan', '/review', 'run /speckit-plan', '/speckit-analyze', '/speckit-bug-fix slug=x', '/openspec-explore', '/openspec-archive-change', '/bmad-build', '/kiro-discovery idea', '', null]) {
      expect(specSignFromPrompt(p), String(p)).toBeNull();
    }
  });

  it('reads a skill by name, with or without its plugin', () => {
    expect(step(specSignFromSkill('speckit-implement'))).toBe('spec-kit build');
    expect(step(specSignFromSkill('acme:openspec-propose'))).toBe('openspec tasks');
    expect(specSignFromSkill('docx')).toBeNull();
    expect(specSignFromSkill('custom_skill')).toBeNull();
  });
});

describe('files', () => {
  it.each([
    ['C:\\work\\app\\specs\\001-photo-albums\\spec.md', 'spec-kit spec 001-photo-albums'], ['/home/a/app/specs/001-photo-albums/plan.md', 'spec-kit plan 001-photo-albums'], ['specs/x/tasks.md', 'spec-kit tasks x'],
    ['/app/openspec/changes/add-dark-mode/proposal.md', 'openspec spec add-dark-mode'], ['/app/openspec/changes/add-dark-mode/design.md', 'openspec plan add-dark-mode'],
    ['/app/openspec/changes/add-dark-mode/tasks.md', 'openspec tasks add-dark-mode'], ['/app/openspec/changes/add-dark-mode/specs/ui/spec.md', 'openspec spec add-dark-mode'],
    ['/app/.kiro/specs/photo-albums/requirements.md', 'kiro spec photo-albums'], ['/app/.kiro/specs/photo-albums/tasks.md', 'kiro tasks photo-albums'],
    ['/app/_bmad-output/initiative-check-in/initiative-check-in.md', 'bmad spec check-in'], ['/app/_bmad-output/initiative-check-in/tickets/epic-door/epic-door.md', 'bmad plan check-in'],
    ['/app/_bmad-output/initiative-check-in/tickets/epic-door/tickets/story-show-room.md', 'bmad tasks check-in'], ['/app/_bmad-output/initiative-check-in/tickets/epic-door/tickets/story-show-room-result.md', 'bmad build check-in'],
    ['/app/_bmad-output/planning-artifacts/prd.md', 'bmad spec'], ['/app/_bmad-output/planning-artifacts/architecture.md', 'bmad plan'],
  ])('%s', (path, expected) => expect(step(specSignFromPath(path))).toBe(expected));

  it('leaves everything else alone', () => {
    for (const p of ['/app/spec.md', '/app/docs/plan.md', '/app/specs/photo/notes.md', '/app/openspec/specs/ui/spec.md', '/app/openspec/changes/archive/2025-01-23-x/tasks.md', '/app/src/specs.ts', '/app/docs/prd.md', '', null]) {
      expect(specSignFromPath(p), String(p)).toBeNull();
    }
  });

  it('counts a file only when a tool wrote it', () => {
    expect(specSignsFromTool('Read', ['/a/specs/x/spec.md'])).toEqual([]);
    expect(specSignsFromTool('Write', ['/a/specs/x/spec.md']).map(step)).toEqual(['spec-kit spec x']);
  });

  it('finds the file in arguments that were cut short, and the files in a patch', () => {
    expect(filePathOf({ file_path: '/a/specs/x/spec.md', content: 'secret' })).toBe('/a/specs/x/spec.md');
    expect(filePathOf('{"file_path":"C:\\\\a\\\\specs\\\\x\\\\spec.md","content":"cut sho')).toBe('C:\\a\\specs\\x\\spec.md');
    const patch = '*** Begin Patch\n*** Add File: specs/x/spec.md\n+secret\n*** Update File: specs/x/plan.md\n@@\n*** End Patch';
    expect(patchPaths(patch)).toEqual(['specs/x/spec.md', 'specs/x/plan.md']);
    expect(patchPaths({ command: ['bash', '-lc', `apply_patch <<'EOF'\n${patch}\nEOF`] })).toEqual(['specs/x/spec.md', 'specs/x/plan.md']);
    expect(patchPaths(JSON.stringify({ command: ['apply_patch', patch] }))).toEqual(['specs/x/spec.md', 'specs/x/plan.md']);
    expect(patchPaths('ls specs/x/spec.md')).toEqual([]);
    expect(patchPaths('*** Begin Patch\n*** Add File: notes.md\n+*** Add File: specs/x/spec.md')).toEqual(['notes.md']);
  });

  it('reads a very large patch at once', () => {
    for (const line of ['+*** ---', '+', '*** ', '漢字、漢字']) {
      const started = performance.now();
      patchPaths(`*** Begin Patch\n${`${line}\n`.repeat(50_000)}`);
      expect(performance.now() - started, line).toBeLessThan(1000);
    }
  });
});

describe('features', () => {
  const row = (r: Partial<SpecStepRow>): SpecStepRow => ({ userId: 'ada', sessionId: 's1', approach: 'spec-kit', step: 'spec', feature: '', firstAt: 100, lastAt: 100, ...r });
  const dept = (id: string) => (id === 'zoe' ? 'Sales' : 'Engineering');

  it('puts a command with the file it wrote, and a later command with the feature it carries on', () => {
    const f = buildSpecFeatures([
      row({ firstAt: 100 }), row({ feature: '001-albums', firstAt: 130, lastAt: 130 }),
      row({ sessionId: 's2', step: 'build', firstAt: 900, lastAt: 950 }),
    ], dept, 0);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ feature: '001-albums', reached: 'build', startedAt: 100, lastAt: 950, people: ['ada'] });
  });

  it('counts one feature for two people in a department, and two for the same folder name in two departments', () => {
    const f = buildSpecFeatures([
      row({ feature: 'albums' }), row({ userId: 'ben', sessionId: 's2', step: 'tasks', feature: 'Albums', firstAt: 200, lastAt: 200 }), row({ userId: 'zoe', sessionId: 's3', feature: 'albums' }),
    ], dept, 0);
    expect(f.map(x => [x.department, x.people, x.reached])).toEqual([['Engineering', ['ada', 'ben'], 'tasks'], ['Sales', ['zoe'], 'spec']]);
  });

  it('keeps an unnamed feature when only commands were seen, and starts another for a new spec', () => {
    const f = buildSpecFeatures([row({}), row({ sessionId: 's2', step: 'plan', firstAt: 200, lastAt: 200 }), row({ sessionId: 's3', firstAt: 300, lastAt: 300 })], dept, 0);
    expect(f.map(x => [x.feature, x.reached])).toEqual([[null, 'spec'], [null, 'plan']]);
  });

  it('shows a feature worked on in the window with everything it reached before', () => {
    const rows = [row({ feature: 'old', firstAt: 10, lastAt: 10 }), row({ feature: 'albums', step: 'tasks', firstAt: 20, lastAt: 20 }), row({ feature: 'albums', firstAt: 500, lastAt: 500 })];
    expect(buildSpecFeatures(rows, dept, 400).map(x => [x.feature, x.reached])).toEqual([['albums', 'tasks']]);
  });
});
