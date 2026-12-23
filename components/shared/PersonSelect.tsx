// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// A drop-down of people, for pages with one in every row. The list is only put in the page once
// someone goes to open it, and taken out when they leave: a list in every row is millions of
// options on a big hub. Focus covers screen readers and voice control, which can open it without a
// pointer or a key.
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { B, cx } from '@/components/precision/ui';

export interface PersonOption { id: string; label: string }

export default function PersonSelect({ value, people, empty, disabled = false, onChange, className, title, label }: {
  value: string; people: PersonOption[];
  /** The choice for nobody, e.g. "Not linked". */
  empty: string;
  disabled?: boolean; onChange: (id: string) => void; className?: string; title?: string; label?: string;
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
      onChange={e => onChange(e.target.value)}
      className={cx(B.select, className)}
      title={title}
      aria-label={label}
    >
      <option value="">{empty}</option>
      {shown.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
    </select>
  );
}
