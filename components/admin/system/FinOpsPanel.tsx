// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the FinOps switches, and the Claude and ChatGPT seat prices.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';
import { ToggleRow, Field } from '@/components/admin/precision-admin';
import type { LoadedConfig } from '@/components/admin/security/parts';

export default function FinOpsPanel({ config }: { config: LoadedConfig }) {
  const [financeModelEfficiencyEnabled, setFinanceModelEfficiencyEnabled] = useState(
    config.financeModelEfficiencyEnabled === true || config.financeModelEfficiencyEnabled === 'true'
  );
  const [financeSaving, setFinanceSaving] = useState(false);
  const [chargebackEnabled, setChargebackEnabled] = useState(
    config.chargebackEnabled === true || config.chargebackEnabled === 'true'
  );
  const [chargebackSaving, setChargebackSaving] = useState(false);
  const [finopsSeatPriceMonthly, setFinopsSeatPriceMonthly] = useState(config.finopsSeatPriceMonthly ? String(config.finopsSeatPriceMonthly) : '');
  const [chatgptSeats, setChatgptSeats] = useState(config.chatgptSeats ? String(config.chatgptSeats) : '');
  const [chatgptSeatPriceMonthly, setChatgptSeatPriceMonthly] = useState(config.chatgptSeatPriceMonthly ? String(config.chatgptSeatPriceMonthly) : '');
  const [seatPriceSaving, setSeatPriceSaving] = useState(false);
  const { showToast } = useToast();

  const handleSaveChargeback = async (nextEnabled: boolean) => {
    setChargebackSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chargebackEnabled: nextEnabled ? 'true' : 'false' }),
      });
      if (res.ok) {
        setChargebackEnabled(nextEnabled);
        showToast('Settings saved successfully', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save settings', 'error');
      }
    } catch {
      showToast('Failed to save settings', 'error');
    } finally {
      setChargebackSaving(false);
    }
  };

  const handleSaveFinanceModelEfficiency = async (nextEnabled: boolean) => {
    setFinanceSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ financeModelEfficiencyEnabled: nextEnabled ? 'true' : 'false' }),
      });
      if (res.ok) {
        setFinanceModelEfficiencyEnabled(nextEnabled);
        showToast('Settings saved successfully', 'success');
      } else {
        const data = await res.json();
        showToast(data.error || 'Failed to save settings', 'error');
      }
    } catch {
      showToast('Failed to save settings', 'error');
    } finally {
      setFinanceSaving(false);
    }
  };

  const handleSaveSeatPrice = async () => {
    setSeatPriceSaving(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ finopsSeatPriceMonthly, chatgptSeats, chatgptSeatPriceMonthly }),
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
      setSeatPriceSaving(false);
    }
  };

  return (
    <Panel title="FinOps" flush>
      <ToggleRow
        first
        label="Enable FinOps (cost and chargeback)"
        hint="Turns on the FinOps surface: per-user AI spend rolled up by cost centre for a calendar month. Visible to admins, managers and any role given it on Admin → Roles."
        checked={chargebackEnabled}
        onChange={handleSaveChargeback}
        disabled={chargebackSaving}
      />
      <ToggleRow
        label="Model efficiency (FinOps)"
        hint="Show the Model efficiency section on FinOps: spend by activity × model with review flags. Estimates, not billing. Requires FinOps (chargeback) enabled."
        checked={financeModelEfficiencyEnabled}
        onChange={handleSaveFinanceModelEfficiency}
        disabled={financeSaving}
      />
      <div className="px-4 py-3 border-t border-[#F2F2F2]">
        <Field label="Claude seat price (USD/month)" hint="With Claude licensed seats under General, used for the unused Claude seats estimate on FinOps, and for the monthly cost estimate of people who rarely use Claude on Work Pulse and Developer Pulse So What." className="max-w-xs">
          <input
            type="number"
            min={0}
            value={finopsSeatPriceMonthly}
            onChange={(e) => setFinopsSeatPriceMonthly(e.target.value)}
            className={cx(B.input, 'w-full sm:w-48')}
            placeholder="e.g. 20"
          />
        </Field>
      </div>
      <div className="px-4 py-3 border-t border-[#F2F2F2] flex flex-col gap-3">
        <p className="m-0 text-[13px] text-[#666666] leading-5 max-w-2xl">
          ChatGPT Enterprise licence. OpenAI charges per seat assigned at the start of each month, apart from usage.
          FinOps shows the licence cost beside ChatGPT usage, never added to it. Leave blank if you do not use ChatGPT.
        </p>
        <div className="flex flex-wrap gap-4">
          <Field label="ChatGPT seats" className="max-w-xs">
            <input
              type="number"
              min={0}
              value={chatgptSeats}
              onChange={(e) => setChatgptSeats(e.target.value)}
              className={cx(B.input, 'w-full sm:w-48')}
              placeholder="e.g. 150"
            />
          </Field>
          <Field label="ChatGPT seat price (USD/month)" className="max-w-xs">
            <input
              type="number"
              min={0}
              value={chatgptSeatPriceMonthly}
              onChange={(e) => setChatgptSeatPriceMonthly(e.target.value)}
              className={cx(B.input, 'w-full sm:w-48')}
              placeholder="e.g. 60"
            />
          </Field>
        </div>
      </div>
      <div className="px-4 py-3 border-t border-[#F2F2F2] flex items-center gap-3">
        <button type="button" onClick={handleSaveSeatPrice} disabled={seatPriceSaving} className={B.primary}>
          {seatPriceSaving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Panel>
  );
}
