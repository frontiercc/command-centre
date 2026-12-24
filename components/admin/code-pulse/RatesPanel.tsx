// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Rates tab: the price per model.
import { useEffect, useState } from 'react';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Notice, B, T, cx } from '@/components/precision/ui';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import { PanelActions, inlineCode } from './parts';

interface ModelRate {
  in: number;
  out: number;
  cacheWrite: number;
  cacheRead: number;
}

interface RatesData {
  rates: Record<string, ModelRate>;
  defaults: Record<string, ModelRate>;
  unpricedModels: string[];
}

const EMPTY_RATE: ModelRate = { in: 0, out: 0, cacheWrite: 0, cacheRead: 0 };
const RATE_LABEL: Record<keyof ModelRate, string> = { in: 'In', out: 'Out', cacheWrite: 'Cache write', cacheRead: 'Cache read' };

export default function RatesPanel({ prefillModel, readOnly = false }: { prefillModel: string | null; readOnly?: boolean }) {
  const [data, setData] = useState<RatesData | null>(null);
  const [rows, setRows] = useState<Array<{ model: string } & ModelRate>>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const { showToast } = useToast();

  const load = () =>
    getJson<RatesData>('/api/pulse/code/rates')
      .then(d => {
        setData(d);
        setFailed(false);
        setRows(Object.entries(d.rates).map(([model, r]) => ({ model, ...r })));
      })
      .catch(() => setFailed(true));

  const retryLoad = () => {
    setRetrying(true);
    load().finally(() => setRetrying(false));
  };

  useEffect(() => { load(); }, []);

  // Deep-link from the Data Quality tab's "Add rate" — prefill a blank row for the model.
  useEffect(() => {
    if (!prefillModel || !data) return;
    setRows(prev => (prev.some(r => r.model === prefillModel)
      ? prev
      : [...prev, { model: prefillModel, ...EMPTY_RATE }]));
  }, [prefillModel, data]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const rates: Record<string, ModelRate> = {};
      for (const row of rows) {
        if (!row.model.trim()) continue;
        rates[row.model.trim()] = { in: row.in, out: row.out, cacheWrite: row.cacheWrite, cacheRead: row.cacheRead };
      }
      const res = await fetch('/api/pulse/code/rates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rates }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      showToast('Model rates saved', 'success');
      load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!data) return failed ? <LoadFailed onRetry={retryLoad} retrying={retrying} title="The model rates could not be loaded." /> : <LoadingSpinner />;

  return (
    <Panel title="Model rates ($/MTok)" flush>
      <div className="px-4 py-3 flex flex-col gap-3">
        {!readOnly && <p className="m-0 text-[13px] text-[#666666] leading-5">
          Overrides and additions to the built-in Anthropic list rates. A model with no entry here (and no
          normalisable Bedrock/Vertex match) prices as unpriced, never silently zero. Add the exact
          provider-decorated model ID (e.g. <code className={inlineCode}>us.anthropic.claude-opus-4-6-v1</code>)
          for real AWS/GCP cost instead of the Anthropic list-rate estimate. ChatGPT and Codex are priced from this
          table too, at OpenAI&apos;s published USD rates for token-based Enterprise contracts (built in, read
          1 November 2026). Customers on credit-based contracts are priced at the same list rates, as Claude is.
          If a ChatGPT or Codex model is listed below as having no rate, add it under its exact name.
        </p>}

        {data.unpricedModels.length > 0 && (
          <Notice tone="warn">Seen with no rate entry: {data.unpricedModels.join(', ')}</Notice>
        )}
      </div>

      <div className="overflow-x-auto border-t border-[#F2F2F2]">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th className={T.th}>Model ID</th>
              <th className={T.th}>In</th>
              <th className={T.th}>Out</th>
              <th className={T.th}>Cache write</th>
              <th className={T.th}>Cache read</th>
              <th className={T.th}><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i} className={T.row}>
                <td className={T.td}>
                  <input
                    value={row.model}
                    onChange={e => setRows(prev => prev.map((r, j) => (j === i ? { ...r, model: e.target.value } : r)))}
                    placeholder="model-id"
                    disabled={readOnly}
                    aria-label="Model ID"
                    className={cx(B.input, 'w-full min-w-[200px] font-mono text-[13px]')}
                  />
                </td>
                {(['in', 'out', 'cacheWrite', 'cacheRead'] as const).map(field => (
                  <td key={field} className={T.td}>
                    <input
                      type="number"
                      step="0.01"
                      disabled={readOnly}
                      value={row[field]}
                      onChange={e => setRows(prev => prev.map((r, j) => (j === i ? { ...r, [field]: parseFloat(e.target.value) || 0 } : r)))}
                      aria-label={`${RATE_LABEL[field]} rate`}
                      className={cx(B.input, 'w-24 tabular-nums')}
                    />
                  </td>
                ))}
                <td className={cx(T.td, 'text-right')}>
                  {!readOnly && <button
                    type="button"
                    onClick={() => setRows(prev => prev.filter((_, j) => j !== i))}
                    className="text-[16px] leading-none px-2 text-[#8F8F8F] hover:text-[#B42318]"
                    aria-label="Remove rate"
                  >
                    ×
                  </button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!readOnly && <PanelActions>
        <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button
          type="button"
          onClick={() => setRows(prev => [...prev, { model: '', ...EMPTY_RATE }])}
          className={B.secondary}
        >
          + Add rate
        </button>
      </PanelActions>}
    </Panel>
  );
}
