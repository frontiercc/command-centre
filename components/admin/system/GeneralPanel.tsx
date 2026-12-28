// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: organisation name, ingest interval, licensed seats, targets and the acceptable use policy.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { Field } from '@/components/admin/precision-admin';
import type { LoadedConfig } from '@/components/admin/security/parts';

export default function GeneralPanel({ config }: { config: LoadedConfig }) {
  const [organisationName, setOrganisationName] = useState(config.organisationName ? String(config.organisationName) : '');
  const [ingestIntervalSeconds, setIngestIntervalSeconds] = useState(config.ingestIntervalSeconds ? String(config.ingestIntervalSeconds) : '60');
  const [acceptableUsePolicy, setAcceptableUsePolicy] = useState(config.acceptableUsePolicy ? String(config.acceptableUsePolicy) : '');
  const [licensedSeats, setLicensedSeats] = useState(config.licensedSeats ? String(config.licensedSeats) : '');
  const [targetDeptAdoptionPct, setTargetDeptAdoptionPct] = useState(config.targetDeptAdoptionPct ? String(config.targetDeptAdoptionPct) : '');
  const [targetDeptRealWorkPct, setTargetDeptRealWorkPct] = useState(config.targetDeptRealWorkPct ? String(config.targetDeptRealWorkPct) : '');
  const [targetCodeDeepPct, setTargetCodeDeepPct] = useState(config.targetCodeDeepPct ? String(config.targetCodeDeepPct) : '');
  const [targetHardlyUsedPct, setTargetHardlyUsedPct] = useState(config.targetHardlyUsedPct ? String(config.targetHardlyUsedPct) : '');
  const [targetFirstTimePct, setTargetFirstTimePct] = useState(config.targetFirstTimePct ? String(config.targetFirstTimePct) : '');
  const [saving, setSaving] = useState(false);
  const { showToast } = useToast();

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ organisationName, ingestIntervalSeconds, acceptableUsePolicy, licensedSeats, targetDeptAdoptionPct, targetDeptRealWorkPct, targetCodeDeepPct, targetHardlyUsedPct, targetFirstTimePct }),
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
      setSaving(false);
    }
  };

  return (
    <Panel title="General" flush>
      <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-4">
        <Field label="Organisation name">
          <input
            type="text"
            value={organisationName}
            onChange={e => setOrganisationName(e.target.value)}
            className={cx(B.input, 'w-full')}
            placeholder="Your organisation name (used in reports)"
          />
        </Field>
        <Field label="Background job interval (seconds)" hint="How often the Hub looks for background jobs that are due, such as syncs and daily summaries. Telemetry arrives by itself, whatever this is set to.">
          <input
            type="number"
            value={ingestIntervalSeconds}
            onChange={e => setIngestIntervalSeconds(e.target.value)}
            className={cx(B.input, 'w-full')}
            min={10}
            max={3600}
          />
        </Field>
        <Field label="Claude licensed seats (optional)" hint="Shown as the Active Users denominator on the dashboard and used for unused seats on FinOps. Blank to hide on the dashboard; FinOps then uses the seat count from the Analytics API key.">
          <input
            type="number"
            value={licensedSeats}
            onChange={e => setLicensedSeats(e.target.value)}
            className={cx(B.input, 'w-full')}
            min={1}
            placeholder="e.g. 150"
          />
        </Field>
        <Field label="Department adoption target (%)" hint="The share of each department active in the last 30 days. On the dashboard, departments below it are marked. Blank for 50; 0 for no target.">
          <input
            type="number"
            value={targetDeptAdoptionPct}
            onChange={e => setTargetDeptAdoptionPct(e.target.value)}
            className={cx(B.input, 'w-full')}
            min={0}
            max={100}
            placeholder="50"
          />
        </Field>
        <Field label="Department depth floor (%)" hint="On Work Pulse, departments where fewer tasks than this reach the top two tiers (meaningful or frontier, as named on Admin → Work Pulse → Tier config) are marked. Blank for 33; 0 for no floor.">
          <input
            type="number"
            value={targetDeptRealWorkPct}
            onChange={e => setTargetDeptRealWorkPct(e.target.value)}
            className={cx(B.input, 'w-full')}
            min={0}
            max={100}
            placeholder="33"
          />
        </Field>
        <Field label="Multi-step work target (%)" hint="The smallest share of a team's Claude Code and Codex sessions that should be multi-step work, not one quick question. Shown on Developer Pulse's Team Coaching and So What. Blank or 0 for no target.">
          <input type="number" value={targetCodeDeepPct} onChange={e => setTargetCodeDeepPct(e.target.value)} className={cx(B.input, 'w-full')} min={0} max={100} placeholder="none" />
        </Field>
        <Field label="Used only once limit (%)" hint="The largest share of a team's AI users who should have used it only once in the last 30 days. Shown on Team Coaching and So What. Blank or 0 for no target.">
          <input type="number" value={targetHardlyUsedPct} onChange={e => setTargetHardlyUsedPct(e.target.value)} className={cx(B.input, 'w-full')} min={0} max={100} placeholder="none" />
        </Field>
        <Field label="Worked first time target (%)" hint="The smallest share of the AI's answers that should work first time, without the person correcting them. Shown on Team Coaching and So What. Blank or 0 for no target.">
          <input type="number" value={targetFirstTimePct} onChange={e => setTargetFirstTimePct(e.target.value)} className={cx(B.input, 'w-full')} min={0} max={100} placeholder="none" />
        </Field>
        <Field label="Acceptable use policy" className="md:col-span-3">
          <textarea
            value={acceptableUsePolicy}
            onChange={e => setAcceptableUsePolicy(e.target.value)}
            className={cx(B.input, 'w-full h-32 leading-5')}
            placeholder="Paste your organisation's acceptable use policy here. This text is used by the AI policy triage system to assess events against your rules."
          />
        </Field>
      </div>
      <div className="px-4 py-3 border-t border-[#F2F2F2] flex items-center gap-3">
        <button type="button" onClick={handleSave} disabled={saving} className={B.primary}>
          {saving ? 'Saving...' : 'Save settings'}
        </button>
      </div>
    </Panel>
  );
}
