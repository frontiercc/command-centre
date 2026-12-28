// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the Core AI model, behind the features named in the hint below.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { Field } from '@/components/admin/precision-admin';
import type { LoadedConfig } from '@/components/admin/security/parts';

const MODEL_FAMILIES = ['haiku', 'sonnet', 'opus'] as const;

function ModelSelect({
  value, onChange, models, loading,
}: {
  value: string;
  onChange: (v: string) => void;
  models: { id: string; display_name: string }[];
  loading: boolean;
}) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cx(B.select, 'w-full max-w-md')}
    >
      {loading && (
        <>
          <option value={value}>{value}</option>
          <option disabled value="">Loading models…</option>
        </>
      )}
      {!loading && models.length === 0 && <option value={value}>{value}</option>}
      {!loading && models.length > 0 && (
        <>
          {/* A saved model the list does not offer shows as itself, never as the first model in the list. */}
          {value !== '' && !models.some(m => m.id === value) && (
            <option value={value}>{value} ({models.some(m => (m as { via?: string }).via === 'bedrock') ? 'not available through Amazon Bedrock' : 'not in your key’s model list'})</option>
          )}
          {MODEL_FAMILIES.map((family) => {
            const group = models.filter((m) => m.id.toLowerCase().includes(family));
            if (!group.length) return null;
            return (
              <optgroup key={family} label={family.charAt(0).toUpperCase() + family.slice(1)}>
                {group.map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name || m.id}</option>
                ))}
              </optgroup>
            );
          })}
          {(() => {
            const other = models.filter((m) => !MODEL_FAMILIES.some((f) => m.id.toLowerCase().includes(f)));
            if (!other.length) return null;
            return (
              <optgroup label="Other">
                {other.map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name || m.id}</option>
                ))}
              </optgroup>
            );
          })()}
        </>
      )}
    </select>
  );
}

export default function CoreAiModelPanel({ config, aiModels, aiModelsLoading }: {
  config: LoadedConfig; aiModels: { id: string; display_name: string }[]; aiModelsLoading: boolean;
}) {
  const [coreAiModel, setCoreAiModel] = useState(config.coreAiModel ? String(config.coreAiModel) : 'claude-haiku-5-5');
  const [coreAiSaving, setCoreAiSaving] = useState(false);
  const { showToast } = useToast();

  const handleSaveCoreAiModel = async () => {
    setCoreAiSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coreAiModel }),
      });
      if (res.ok) {
        showToast('Settings saved successfully', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save settings', 'error');
      }
    } catch {
      showToast('Failed to save settings', 'error');
    } finally {
      setCoreAiSaving(false);
    }
  };

  return (
    <Panel title="Core AI model" flush>
      <div className="p-4">
        <Field
          label="Model"
          hint="Runs the dashboard briefing, the daily anomaly check, Reports, intent assessment, personal-data checks, session descriptions, by-hand time estimates and the check on whether answers worked first time. Personal weekly briefings use it too, unless Admin → Work Pulse sets another. Many of these run for every session or matched prompt, so a larger model costs a lot more. The default is Claude Haiku."
        >
          <ModelSelect
            value={coreAiModel}
            onChange={setCoreAiModel}
            models={aiModels}
            loading={aiModelsLoading}
          />
        </Field>
      </div>
      <div className="px-4 py-3 border-t border-[#F2F2F2] flex items-center gap-3">
        <button type="button" onClick={handleSaveCoreAiModel} disabled={coreAiSaving} className={B.primary}>
          {coreAiSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Panel>
  );
}
