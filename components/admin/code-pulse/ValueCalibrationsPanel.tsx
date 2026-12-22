// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Value tab: the inputs behind the value estimate.
import { useEffect, useState } from 'react';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, Tag, SubHead, B, cx } from '@/components/precision/ui';
import { ToggleRow, Field } from '@/components/admin/precision-admin';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import { PanelActions } from './parts';

const VALUE_DEFAULTS: Record<string, string> = {
  codeValueLiftPct: '30', codeValueLoadedComp: '300000', codeValueCodingHrs: '15',
  timeSavedMinPerPr: '150', timeSavedMinPerCommit: '20',
};
const normDefault = (key: string, val: unknown) => {
  const s = val == null ? '' : String(val);
  return s === '' || s === VALUE_DEFAULTS[key] ? '' : s;
};

export default function ValueCalibrationsPanel() {
  const [form, setForm] = useState({
    codeValueEnabled: 'true',
    codeValueLiftPct: '',
    codeValueLoadedComp: '',
    codeValueCodingHrs: '',
    codeValueTeamSize: '',
    codeValueAnnualSpend: '',
    timeSavedMinPerPr: '',
    timeSavedMinPerCommit: '',
  });
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();

  const load = () =>
    getJson<Record<string, string | undefined>>('/api/config')
      .then(c => {
        setForm(f => ({
          ...f,
          codeValueEnabled: String(c.codeValueEnabled ?? 'true'),
          codeValueLiftPct: normDefault('codeValueLiftPct', c.codeValueLiftPct),
          codeValueLoadedComp: normDefault('codeValueLoadedComp', c.codeValueLoadedComp),
          codeValueCodingHrs: normDefault('codeValueCodingHrs', c.codeValueCodingHrs),
          codeValueTeamSize: c.codeValueTeamSize ?? '',
          codeValueAnnualSpend: c.codeValueAnnualSpend ?? '',
          timeSavedMinPerPr: normDefault('timeSavedMinPerPr', c.timeSavedMinPerPr),
          timeSavedMinPerCommit: normDefault('timeSavedMinPerCommit', c.timeSavedMinPerCommit),
        }));
        setLoaded(true);
      })
      .catch(() => {})
      .finally(() => setLoading(false));

  const retryLoad = () => {
    setRetrying(true);
    load().finally(() => setRetrying(false));
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      showToast('Value calibrations saved. Applies org-wide', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSaving(false);
    }
  };

  const fields: Array<{ key: keyof typeof form; label: string; placeholder: string; hint: string }> = [
    { key: 'codeValueLiftPct', label: 'Productivity lift (%)', placeholder: '30', hint: 'Anthropic enterprise benchmark. Override with your own measurement.' },
    { key: 'codeValueLoadedComp', label: 'Loaded annual comp (USD)', placeholder: '300000', hint: 'Per engineer, fully loaded.' },
    { key: 'codeValueCodingHrs', label: 'Coding hours / week', placeholder: '15', hint: 'Used only for the "time recovered" figure.' },
    { key: 'codeValueTeamSize', label: 'Team size (blank = from data)', placeholder: 'active Code users', hint: 'Leave blank to use active Code users in the period.' },
    { key: 'codeValueAnnualSpend', label: 'Annual spend (blank = from data)', placeholder: 'annualised from usage', hint: 'Leave blank to annualise from measured spend.' },
  ];

  const timeSavedFields: Array<{ key: keyof typeof form; label: string; placeholder: string }> = [
    { key: 'timeSavedMinPerPr', label: 'Minutes per PR', placeholder: '150' },
    { key: 'timeSavedMinPerCommit', label: 'Minutes per AI-assisted commit', placeholder: '20' },
  ];

  if (loading) return <LoadingSpinner />;
  if (!loaded) return <LoadFailed onRetry={retryLoad} retrying={retrying} />;

  return (
    <Panel
      title="Value estimate calibrations"
      subtitle="The headline value is computed from measured usage plus these inputs. Saving applies org-wide."
      right={<Tag tone="judged">Estimate</Tag>}
      flush
    >
      <ToggleRow
        first
        label="Show the Value view"
        checked={form.codeValueEnabled !== 'false'}
        onChange={next => setForm(f => ({ ...f, codeValueEnabled: next ? 'true' : 'false' }))}
      />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-4 py-4 border-t border-[#F2F2F2]">
        {fields.map(fd => (
          <Field key={fd.key} label={fd.label} hint={fd.hint}>
            <input
              value={form[fd.key]}
              placeholder={fd.placeholder}
              onChange={ev => setForm(f => ({ ...f, [fd.key]: ev.target.value }))}
              className={cx(B.input, 'w-full')}
            />
          </Field>
        ))}
      </div>

      <div className="px-4 py-4 border-t border-[#F2F2F2]">
        <SubHead right={<Tag tone="judged">Estimate</Tag>}>Time saved (bottom-up estimate)</SubHead>
        <p className="m-0 mb-3 text-[13px] text-[#8F8F8F] leading-5">
          Minutes-per-task assumptions behind the Time saved card on the Value page. Blank uses the default shown as a placeholder.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {timeSavedFields.map(fd => (
            <Field key={fd.key} label={fd.label}>
              <input
                value={form[fd.key]}
                placeholder={fd.placeholder}
                onChange={ev => setForm(f => ({ ...f, [fd.key]: ev.target.value }))}
                className={cx(B.input, 'w-full')}
              />
            </Field>
          ))}
        </div>
      </div>

      <PanelActions>
        <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
          {saving ? 'Saving...' : 'Save'}
        </button>
      </PanelActions>
    </Panel>
  );
}
