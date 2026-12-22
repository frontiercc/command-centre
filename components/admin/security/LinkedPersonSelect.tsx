// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Which person's activity a sign-in belongs to. The list of people is only put in the page once
// someone goes to open it, and taken out when they leave: a list in every row is millions of
// options on a big hub. Focus covers screen readers and voice control, which can open it without a
// pointer or a key.
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { B, cx } from '@/components/precision/ui';
import type { AgentRow } from './parts';

export default function LinkedPersonSelect({ value, people, disabled, onChange }: {
  value: string; people: AgentRow[]; disabled: boolean; onChange: (id: string | null) => void;
}) {
  const [opened, setOpened] = useState(false);
  // At once, so the list is there when the browser opens it.
  const open = () => { if (!opened) flushSync(() => setOpened(true)); };
  const shown = opened ? people : people.filter(p => p.id === value);
  return (
    <select
      value={value}
      disabled={disabled}
      onPointerDown={open}
      onKeyDown={open}
      onFocus={() => setOpened(true)}
      onBlur={() => setOpened(false)}
      onChange={e => onChange(e.target.value || null)}
      className={cx(B.select, 'py-1 max-w-[160px] disabled:opacity-50')}
      title="Link this sign-in to the same person in Claude telemetry"
    >
      <option value="">Not linked</option>
      {shown.map(p => <option key={p.id} value={p.id}>{p.display_name ?? p.id}</option>)}
    </select>
  );
}
