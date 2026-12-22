// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The model picker of the Developer Pulse admin page.
import { B, cx } from '@/components/precision/ui';

const FAMILIES = ['haiku', 'sonnet', 'opus'] as const;

export default function ModelSelect({
  value, onChange, models, loading, followLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  models: { id: string; display_name: string }[];
  loading: boolean;
  /** When set, a first option (value '') that follows another setting. */
  followLabel?: string;
}) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className={cx(B.select, 'w-full')}
    >
      {followLabel !== undefined && <option value="">{followLabel}</option>}
      {loading && (
        <>
          {value !== '' && <option value={value}>{value}</option>}
          <option disabled value="__loading">Loading models…</option>
        </>
      )}
      {!loading && models.length === 0 && value !== '' && <option value={value}>{value}</option>}
      {!loading && models.length > 0 && (
        <>
          {/* A saved model the list does not offer shows as itself, never as the first model in the list. */}
          {value !== '' && !models.some(m => m.id === value) && (
            <option value={value}>{value} ({models.some(m => (m as { via?: string }).via === 'bedrock') ? 'not available through Amazon Bedrock' : 'not in your key’s model list'})</option>
          )}
          {FAMILIES.map(family => {
            const group = models.filter(m => m.id.toLowerCase().includes(family));
            if (!group.length) return null;
            return (
              <optgroup key={family} label={family.charAt(0).toUpperCase() + family.slice(1)}>
                {group.map(m => <option key={m.id} value={m.id}>{m.display_name || m.id}</option>)}
              </optgroup>
            );
          })}
          {(() => {
            const other = models.filter(m => !FAMILIES.some(f => m.id.toLowerCase().includes(f)));
            if (!other.length) return null;
            return (
              <optgroup key="other" label="Other">
                {other.map(m => <option key={m.id} value={m.id}>{m.display_name || m.id}</option>)}
              </optgroup>
            );
          })()}
        </>
      )}
    </select>
  );
}
