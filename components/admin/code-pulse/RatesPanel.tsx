// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Rates tab: the price per model.
import { useEffect, useState } from 'react';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Notice, B, T, cx } from '@/components/precision/ui';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import { PanelActions } from './parts';
import { RATE_FIELDS, blankRow, isZeroRate, ownRates, ratesFromRows, rowOf, type RateRow } from '@/lib/pulse/code/rate-rows';
import type { ModelRate } from '@/lib/pulse/code/rates';

interface RatesData {
  rates: Record<string, ModelRate>;
  defaults: Record<string, ModelRate>;
  /** Models this hub has its own price for. */
  stored: string[];
  unpricedModels: string[];
}

const RATE_LABEL: Record<keyof ModelRate, string> = { in: 'In', out: 'Out', cacheWrite: 'Cache write', cacheRead: 'Cache read' };

export default function RatesPanel({ prefillModel, readOnly = false }: { prefillModel: string | null; readOnly?: boolean }) {
  const [data, setData] = useState<RatesData | null>(null);
  const [rows, setRows] = useState<RateRow[]>([]);
  /** Models put back to the built-in price, not saved yet. */
  const [putBack, setPutBack] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const { showToast } = useToast();

  const load = () =>
    getJson<RatesData>('/api/pulse/code/rates')
      .then(d => {
        setData(d);
        setFailed(false);
        setPutBack(new Set());
        setRows(Object.entries(d.rates).map(([model, r]) => rowOf(model, r)));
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
      : [...prev, blankRow(prefillModel)]));
  }, [prefillModel, data]);

  const handleSave = async () => {
    if (!data) return;
    const typed = ratesFromRows(rows);
    if ('error' in typed) { showToast(typed.error, 'error'); return; }
    const rates = ownRates(typed.rates, data.defaults);
    setSaving(true);
    try {
      const res = await fetch('/api/pulse/code/rates', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rates }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      // Stored here before and equal to the built-in price now, so no longer stored.
      const back = data.stored.filter(m => data.defaults[m] && !rates[m]).length;
      showToast(back > 0 ? `Model rates saved. ${back} ${back === 1 ? 'row' : 'rows'} went back to the built-in price` : 'Model rates saved', 'success');
      load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (!data) return failed ? <LoadFailed onRetry={retryLoad} retrying={retrying} title="The model rates could not be loaded." /> : <LoadingSpinner />;

  /** Changed on screen from the built-in price, or stored on this hub when the page loaded and not yet put back. */
  const isOwn = (row: RateRow) => {
    const builtIn = row.saved ? data.defaults[row.model] : undefined;
    return !builtIn || RATE_FIELDS.some(k => Number(row[k]) !== builtIn[k]) || (data.stored.includes(row.model) && !putBack.has(row.model));
  };
  const free = Object.entries(data.rates).filter(([, r]) => isZeroRate(r)).map(([model]) => model);

  return (
    <Panel title="Model rates ($/MTok)" flush>
      <div className="px-4 py-3 flex flex-col gap-3">
        {!readOnly && <p className="m-0 text-[13px] text-[#666666] leading-5">
          Prices start as Anthropic&apos;s and OpenAI&apos;s published ones, and any you leave equal to those follow later
          corrections. A price you change stays as you set it. Changing one reprices every month that isn&apos;t closed in FinOps.
        </p>}

        {data.unpricedModels.length > 0 && (
          <Notice tone="warn">Not priced yet: {data.unpricedModels.join(', ')}. Add each under its exact name.</Notice>
        )}
        {free.length > 0 && (
          <Notice tone="warn">Priced at $0 on this hub, so its use counts as free: {free.join(', ')}</Notice>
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
              <th className={T.th}>Set by</th>
              <th className={T.th}><span className="sr-only">Change</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const builtIn = row.saved ? data.defaults[row.model] : undefined;
              const own = isOwn(row);
              return (
              <tr key={i} className={T.row}>
                <td className={T.td}>
                  <input
                    value={row.model}
                    onChange={e => setRows(prev => prev.map((r, j) => (j === i ? { ...r, model: e.target.value } : r)))}
                    placeholder="model-id"
                    disabled={readOnly || row.saved}
                    aria-label="Model ID"
                    className={cx(B.input, 'w-full min-w-[200px] font-mono text-[13px]')}
                  />
                </td>
                {RATE_FIELDS.map(field => (
                  <td key={field} className={T.td}>
                    <input
                      type="number"
                      step="0.01"
                      disabled={readOnly}
                      value={row[field]}
                      onChange={e => setRows(prev => prev.map((r, j) => (j === i ? { ...r, [field]: e.target.value } : r)))}
                      aria-label={`${RATE_LABEL[field]} rate`}
                      className={cx(B.input, 'w-24 tabular-nums')}
                    />
                  </td>
                ))}
                <td className={cx(T.td, 'whitespace-nowrap text-[13px] text-[#666666]')}>{own ? 'This hub' : 'Built in'}</td>
                <td className={cx(T.td, 'text-right whitespace-nowrap')}>
                  {!readOnly && builtIn && own && <button
                    type="button"
                    onClick={() => {
                      setRows(prev => prev.map((r, j) => (j === i ? rowOf(r.model, builtIn) : r)));
                      setPutBack(prev => new Set(prev).add(row.model));
                    }}
                    className={B.link}
                  >
                    Use built-in price
                  </button>}
                  {!readOnly && !builtIn && <button
                    type="button"
                    onClick={() => setRows(prev => prev.filter((_, j) => j !== i))}
                    className="text-[16px] leading-none px-2 text-[#8F8F8F] hover:text-[#B42318]"
                    aria-label="Remove rate"
                  >
                    ×
                  </button>}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!readOnly && <PanelActions>
        <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button
          type="button"
          onClick={() => setRows(prev => [...prev, blankRow()])}
          className={B.secondary}
        >
          + Add rate
        </button>
      </PanelActions>}
    </Panel>
  );
}
