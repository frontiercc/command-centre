// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Spec-driven development, recognised from what Claude Code and Codex already send. Pure and
 * client-safe, so every rule is unit-tested.
 *
 * A team working this way writes a spec, a plan and a list of tasks for a feature before the code.
 * Two signs give each step away: the command or skill a person runs (/speckit-specify,
 * $openspec-propose), and the file the AI writes for it (specs/<feature>/spec.md). Only the
 * approach, the step and the feature's folder name are kept, never a file's contents.
 *
 * The approaches, from each tool's own documentation (read 24 December 2026; both the current
 * names and the ones they replaced are recognised, because installed copies stay as they are):
 *  - GitHub Spec Kit: /speckit-specify, -plan, -tasks, -implement (were /speckit.specify ...);
 *    specs/<feature>/spec.md, plan.md, tasks.md.
 *  - OpenSpec: /opsx:propose, :new, :ff, :apply, or the skills openspec-propose,
 *    openspec-apply-change ... (were /openspec:proposal, :apply);
 *    openspec/changes/<change>/proposal.md, design.md, tasks.md and specs/**.
 *  - Kiro-style specs (Kiro, cc-sdd): /kiro-spec-requirements, -design, -tasks, /kiro-impl (were
 *    /kiro:spec-init ...); .kiro/specs/<feature>/requirements.md, design.md, tasks.md.
 *  - BMAD: /bmad-prd, -architecture, -create-story, -dev-story ...; files under _bmad-output/.
 */

export type SpecStep = 'spec' | 'plan' | 'tasks' | 'build';
export const SPEC_STEPS: readonly SpecStep[] = ['spec', 'plan', 'tasks', 'build'];
export const SPEC_STEP_LABELS: Record<SpecStep, string> = {
  spec: 'Spec written', plan: 'Plan written', tasks: 'Broken into tasks', build: 'Being built',
};

export type SpecApproach = 'spec-kit' | 'openspec' | 'kiro' | 'bmad';
export const SPEC_APPROACH_LABELS: Record<SpecApproach, string> = {
  'spec-kit': 'GitHub Spec Kit', openspec: 'OpenSpec', kiro: 'Kiro specs', bmad: 'BMAD Method',
};

export interface SpecSign { approach: SpecApproach; step: SpecStep; feature: string | null }

const MAX_FEATURE = 100;

/** Command and skill names, without the leading / or $, lower-cased. */
const COMMANDS: Array<[RegExp, SpecApproach, SpecStep]> = [
  [/^speckit[.:-]specify$/, 'spec-kit', 'spec'],
  [/^speckit[.:-]plan$/, 'spec-kit', 'plan'],
  [/^speckit[.:-]tasks$/, 'spec-kit', 'tasks'],
  [/^speckit[.:-]implement$/, 'spec-kit', 'build'],
  // One step in OpenSpec: the proposal, the design and the task list together.
  [/^(?:opsx|openspec)[.:-](?:propose|proposal|ff|ff-change)$/, 'openspec', 'tasks'],
  [/^(?:opsx|openspec)[.:-](?:new|new-change)$/, 'openspec', 'spec'],
  [/^(?:opsx|openspec)[.:-](?:apply|apply-change)$/, 'openspec', 'build'],
  [/^kiro[.:-]spec-(?:init|requirements|quick|batch)$/, 'kiro', 'spec'],
  [/^kiro[.:-]spec-design$/, 'kiro', 'plan'],
  [/^kiro[.:-]spec-tasks$/, 'kiro', 'tasks'],
  [/^kiro[.:-](?:spec-)?impl$/, 'kiro', 'build'],
  // bmad-build and bmad-quick-dev also run with no spec at all, so they say nothing here.
  [/^bmad[.:-](?:bmm-)?(?:prd|create-prd|spec)$/, 'bmad', 'spec'],
  [/^bmad[.:-](?:bmm-)?(?:architecture|create-architecture)$/, 'bmad', 'plan'],
  [/^bmad[.:-](?:bmm-)?(?:create-epics-and-stories|create-story)$/, 'bmad', 'tasks'],
  [/^bmad[.:-](?:bmm-)?dev-story$/, 'bmad', 'build'],
];

function fromName(name: string): { approach: SpecApproach; step: SpecStep } | null {
  const n = name.trim().toLowerCase();
  // A plugin's skill arrives as plugin:skill.
  for (const candidate of [n, n.slice(n.lastIndexOf(':') + 1)]) {
    const hit = COMMANDS.find(([re]) => re.test(candidate));
    if (hit) return { approach: hit[1], step: hit[2] };
  }
  return null;
}

/** A step from a skill's or command's name. */
export function specSignFromSkill(name: string | null | undefined): SpecSign | null {
  const hit = name ? fromName(name) : null;
  return hit ? { ...hit, feature: null } : null;
}

/** Commands given the feature's folder name. The others take a description, and make the folder themselves. */
const takesFolder = (approach: SpecApproach, command: string) => approach === 'openspec' || (approach === 'kiro' && !/init|quick|batch/i.test(command));

/** A step from a prompt that runs a command, with the feature where the command is given its folder name. */
export function specSignFromPrompt(prompt: string | null | undefined): SpecSign | null {
  const m = /^\s*[/$]([\w.:-]{3,80})(?:[^\S\n]+([^\n]*))?/.exec(prompt ?? '');
  const hit = m ? fromName(m[1]) : null;
  if (!m || !hit) return null;
  const words = (m[2] ?? '').trim().split(/\s+/).filter(Boolean);
  // "add-dark-mode" is a folder name; "Build a photo organiser" is what the person wants.
  const named = words[0] && takesFolder(hit.approach, m[1]) && (words.length === 1 || words[1].startsWith('-')) && /^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(words[0]);
  return { ...hit, feature: named ? words[0].slice(0, MAX_FEATURE) : null };
}

const feature = (name: string): string => name.slice(0, MAX_FEATURE);

/** A step from a file the AI wrote. The first rule whose folder matches decides, so one tool's files are never read as another's. */
export function specSignFromPath(path: string | null | undefined): SpecSign | null {
  const p = (path ?? '').trim().replace(/\\/g, '/');
  if (!p || p.length > 1000) return null;
  const at = (folder: string) => { const i = `/${p}`.toLowerCase().lastIndexOf(`/${folder}/`); return i < 0 ? null : `/${p}`.slice(i + folder.length + 2); };

  const kiro = at('.kiro/specs');
  if (kiro) {
    const m = /^([^/]+)\/(requirements|bugfix|design|tasks)\.md$/i.exec(kiro);
    return m ? { approach: 'kiro', step: ({ requirements: 'spec', bugfix: 'spec', design: 'plan', tasks: 'tasks' } as const)[m[2].toLowerCase() as 'design'], feature: feature(m[1]) } : null;
  }
  if (at('openspec')) {
    const change = at('openspec/changes');
    const m = change ? /^([^/]+)\/(?:(proposal|design|tasks)\.md|specs\/.+\.md)$/i.exec(change) : null;
    if (!m || m[1].toLowerCase() === 'archive') return null;
    const step = m[2]?.toLowerCase() === 'design' ? 'plan' : m[2]?.toLowerCase() === 'tasks' ? 'tasks' : 'spec';
    return { approach: 'openspec', step, feature: feature(m[1]) };
  }
  const bmad = at('_bmad-output');
  if (bmad) {
    const file = bmad.slice(bmad.lastIndexOf('/') + 1).toLowerCase();
    if (!file.endsWith('.md')) return null;
    const folder = /^initiative-([^/]+)\//i.exec(bmad)?.[1] ?? null;
    const step: SpecStep | null = /^story-.*-result\.md$/.test(file) ? 'build'
      : /^story-|^\d+-\d+-|^epics?(?:-and-stories)?\.md$/.test(file) ? 'tasks'
      : /^epic-|architecture/.test(file) || /(?:^|\/)arch-/i.test(bmad) ? 'plan'
      : /^initiative-|prd/.test(file) || /(?:^|\/)prd-/i.test(bmad) ? 'spec' : null;
    return step ? { approach: 'bmad', step, feature: folder ? feature(folder) : null } : null;
  }
  const m = /(?:^|\/)specs\/([^/]+)\/(spec|plan|tasks)\.md$/i.exec(p);
  return m ? { approach: 'spec-kit', step: m[2].toLowerCase() as SpecStep, feature: feature(m[1]) } : null;
}

/** Tools that write a file. */
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'write_file', 'apply_patch']);

/** Steps from a tool call that worked: the files it wrote, read from its arguments and never kept. */
export function specSignsFromTool(tool: string | null | undefined, paths: Array<string | null | undefined>): SpecSign[] {
  if (!tool || !WRITE_TOOLS.has(tool.toLowerCase())) return [];
  return paths.flatMap(p => specSignFromPath(p) ?? []);
}

/** The file a tool call was given, from its arguments (an object, or JSON that may have been cut short). */
export function filePathOf(args: unknown): string | null {
  if (args && typeof args === 'object') {
    const p = (args as { file_path?: unknown }).file_path;
    return typeof p === 'string' ? p : null;
  }
  const m = typeof args === 'string' ? /"file_path"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(args) : null;
  return m ? m[1].replace(/\\(["\\/])/g, '$1') : null;
}

/** The files a patch names: Codex's apply_patch, or a command that carries one. */
export function patchPaths(input: unknown): string[] {
  const raw = typeof input === 'string' ? input : JSON.stringify(input ?? '');
  if (!raw.includes('*** ')) return [];
  // Arguments sent as JSON carry the patch on one line, its line ends written as \n.
  const lines = (raw.includes('\n') ? raw : raw.replace(/\\n/g, '\n')).split('\n');
  // Line by line, so a very large patch is read in one pass.
  const paths = lines.flatMap(line => /^[\s"'[({]{0,20}\*\*\* (?:Add File|Update File|Move to): ([^"]{1,1000})/.exec(line)?.[1].trim().replace(/\\+r?$/, '') ?? []);
  return [...new Set(paths)];
}

/* ── Counting ─────────────────────────────────────────────────────────────── */

export interface SpecStepRow {
  userId: string;
  sessionId: string;
  approach: SpecApproach;
  step: SpecStep;
  /** Empty when only a command was seen, with no folder name. */
  feature: string;
  firstAt: number;
  lastAt: number;
}

export interface SpecFeature {
  approach: SpecApproach;
  /** The feature's folder name; null when only commands were seen. */
  feature: string | null;
  /** The furthest step reached. */
  reached: SpecStep;
  department: string | null;
  people: string[];
  startedAt: number;
  lastAt: number;
}

const rank = (s: SpecStep) => SPEC_STEPS.indexOf(s);

/**
 * Features from the stored steps. A named feature is one per department and folder name, so two
 * people on the same feature count it once. A step with no name (a command alone) joins the feature
 * its person was on: one from the same session first, else their latest one of that approach before
 * it. With none, it is a feature of its own, unnamed. `since` keeps the features worked on since then.
 */
export function buildSpecFeatures(rows: SpecStepRow[], departmentOf: (userId: string) => string | null, since: number): SpecFeature[] {
  interface Acc extends SpecFeature { users: Set<string> }
  const all = new Map<string, Acc>();
  // Each person's steps on each approach, with the feature they went to.
  const touches = new Map<string, Array<{ key: string; session: string; at: number }>>();
  const who = (r: SpecStepRow) => `${r.userId}\u0000${r.approach}`;
  const add = (key: string, r: SpecStepRow, name: string | null) => {
    const f = all.get(key) ?? {
      approach: r.approach, feature: name, reached: r.step, department: departmentOf(r.userId), people: [],
      startedAt: r.firstAt, lastAt: r.lastAt, users: new Set<string>(),
    };
    if (rank(r.step) > rank(f.reached)) f.reached = r.step;
    f.startedAt = Math.min(f.startedAt, r.firstAt);
    f.lastAt = Math.max(f.lastAt, r.lastAt);
    f.users.add(r.userId);
    all.set(key, f);
    const mine = touches.get(who(r)) ?? [];
    mine.push({ key, session: r.sessionId, at: r.firstAt });
    touches.set(who(r), mine);
  };
  const byTime = [...rows].sort((a, b) => a.firstAt - b.firstAt || rank(a.step) - rank(b.step) || a.sessionId.localeCompare(b.sessionId));
  for (const r of byTime) if (r.feature) add([departmentOf(r.userId) ?? r.userId, r.approach, r.feature.toLowerCase()].join('\u0000'), r, r.feature);
  for (const r of byTime) {
    if (r.feature) continue;
    let best: { key: string; score: number } | null = null;
    for (const t of touches.get(who(r)) ?? []) {
      // The same session wins whatever the order: the command comes before the file it writes.
      const score = t.session === r.sessionId ? Number.MAX_SAFE_INTEGER - Math.abs(t.at - r.firstAt)
        : t.at <= r.firstAt && r.step !== 'spec' ? t.at : -1;
      if (score >= 0 && (!best || score > best.score)) best = { key: t.key, score };
    }
    add(best?.key ?? ['', r.userId, r.approach, r.sessionId].join('\u0000'), r, null);
  }
  return [...all.values()].filter(f => f.lastAt >= since)
    .map(({ users, ...f }) => ({ ...f, people: [...users].sort() }))
    .sort((a, b) => b.lastAt - a.lastAt || (a.feature ?? '').localeCompare(b.feature ?? ''));
}
