// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Who and where a use case applies to: its departments, chosen from the ones people are in, and its
// products. Used when a use case is added, imported, ideated or edited.
import { useEffect, useState } from 'react';
import { B, cx } from '@/components/precision/ui';
import { labelForUseCaseSurface } from '@/lib/usecases/dept-boxes';
import { matchDepartments } from '@/lib/usecases/department-names';

// Labelled by what is connected: with OpenAI, Work and Code take in ChatGPT and Codex.
const SURFACE_VALUES = ['cowork', 'code', 'chat'] as const;

/** The departments a use case can be given: null until read; `failed` when they could not be. */
export interface RealDepartments { list: string[] | null; failed: boolean; retry: () => void }

export function useRealDepartments(): RealDepartments {
  const [list, setList] = useState<string[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    fetch('/api/use-cases/departments')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => { if (!Array.isArray(d)) throw new Error('not a list'); if (live) setList(d); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  return { list, failed, retry: () => setAttempt(n => n + 1) };
}

const EVERYONE = '__everyone';
const chip = 'inline-flex items-center gap-1 text-[13px] text-[#4D4D4D] bg-[#F2F2F2] rounded-[6px] px-1.5 py-0.5';

/** `undecided`: nothing has been chosen yet, so an empty value does not read as Everyone. */
export function DepartmentPicker({ id, value, onChange, real, undecided = false }: {
  id: string;
  value: string[];
  onChange: (departments: string[]) => void;
  real: RealDepartments;
  undecided?: boolean;
}) {
  const left = (real.list ?? []).filter(d => !value.includes(d));
  const everyoneOffered = undecided || value.length > 0;
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {value.map(d => (
        <span key={d} className={chip}>
          {d}
          <button type="button" onClick={() => onChange(value.filter(v => v !== d))} aria-label={`Remove ${d}`} className="px-0.5 text-[#8F8F8F] hover:text-[#0A0A0A]">&times;</button>
        </span>
      ))}
      {value.length === 0 && !undecided && real.list !== null && <span className={chip}>Everyone</span>}
      {real.list === null ? (
        <span className="text-[13px] text-[#8F8F8F]">
          {real.failed
            ? <>The departments couldn&apos;t be loaded. <button type="button" onClick={real.retry} className={B.link}>Try again</button></>
            : 'Loading departments…'}
        </span>
      ) : left.length === 0 && !everyoneOffered ? (
        real.list.length === 0 && <span className="text-[13px] text-[#8F8F8F]">No one has a department yet.</span>
      ) : (
        <select
          id={id}
          value=""
          onChange={e => {
            if (e.target.value === EVERYONE) onChange([]);
            else if (e.target.value) onChange([...value, e.target.value]);
          }}
          className={cx(B.select, 'text-[13px]')}
        >
          <option value="">{undecided ? 'Choose' : left.length === 0 ? 'Change' : 'Add a department'}</option>
          {everyoneOffered && <option value={EVERYONE}>Everyone</option>}
          {left.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
      )}
    </div>
  );
}

/**
 * The departments of a use case an AI drafted. `chosen` is what it would be saved with, null while
 * someone still has to choose: the real list is not read, or a name in it is nobody's department.
 */
export function draftedDepartments(given: string[] | undefined, picked: string[] | undefined, real: string[] | null): { chosen: string[] | null; known: string[]; unknown: string[] } {
  if (real === null) return { chosen: null, known: [], unknown: [] };
  const { known, unknown } = matchDepartments(given ?? [], real);
  return { chosen: picked ?? (unknown.length > 0 ? null : known), known, unknown: picked ? [] : unknown };
}

export function DraftedDepartments({ id, given, picked, onChange, real }: {
  id: string;
  given: string[] | undefined;
  /** What the person chose, or undefined while they have not. */
  picked: string[] | undefined;
  onChange: (departments: string[]) => void;
  real: RealDepartments;
}) {
  const { chosen, known, unknown } = draftedDepartments(given, picked, real.list);
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[13px] text-[#666666]">Departments</label>
      <DepartmentPicker id={id} value={chosen ?? known} onChange={onChange} real={real} undecided={chosen === null} />
      {unknown.length > 0 && (
        <span className="text-[13px] text-[#B54708]">
          No one is in a department called {unknown.join(' or ')}. Choose who this is for before adding it.
          {known.length > 0 && <>{' '}<button type="button" onClick={() => onChange(known)} className={B.link}>Keep {known.join(', ')} only</button></>}
        </span>
      )}
    </div>
  );
}

export function ProductPicker({ value, onChange, connected }: {
  value: string[];
  onChange: (surfaces: string[]) => void;
  connected: { claude: boolean; openai: boolean } | null;
}) {
  return (
    <div className="flex items-center gap-x-4 gap-y-1.5 flex-wrap">
      {SURFACE_VALUES
        .filter(v => v !== 'chat' || value.includes(v) || !connected || connected.claude || !connected.openai)
        .map(v => (
          <label key={v} className="flex items-center gap-1.5 text-[14px] text-[#333333] cursor-pointer">
            <input
              type="checkbox"
              checked={value.includes(v)}
              onChange={() => onChange(value.includes(v) ? value.filter(s => s !== v) : [...value, v])}
              className="accent-[#0A0A0A]"
            />
            {labelForUseCaseSurface(v, connected)}
          </label>
        ))}
    </div>
  );
}
