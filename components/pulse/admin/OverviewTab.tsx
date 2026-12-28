// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useState } from 'react';
import GenerateBriefingButton from '@/components/pulse/GenerateBriefingButton';
import CapabilityQueue from '@/components/pulse/CapabilityQueue';
import PsrBaselines from '@/components/pulse/admin/PsrBaselines';
import { Panel, Figure, B, cx, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { LoadFailed } from '@/components/admin/load-settings';
import { ToggleRow, Field, SaveMsg } from '@/components/admin/precision-admin';

interface ModuleConfig {
  pulseEnabled: string;
  pulseClassifierModel: string;
  pulseBriefingModel: string;
  /** '' = follow the Core AI model. */
  pulseUserBriefingModel: string;
  pulseSessionDescriptionsEnabled: string;
  replyOutcomesEnabled: string;
  pulseClassifyChatgpt: string;
  claudeInOfficeShown: string;
  humanTimeEnabled: string;
  coreAiModel: string;
}

interface PulseStats {
  classifiedTotal: number;
  classifiedThisWeek: number;
  failedTotal: number;
  briefingsTotal: number;
  eventsTotal: number;
}

interface OverviewTabProps {
  config: ModuleConfig;
  /** False until the saved settings have loaded; the form is not shown before then. */
  configLoaded: boolean;
  retrying: boolean;
  onRetry: () => void;
  stats: PulseStats | null;
  saving: boolean;
  saveMsg: string | null;
  onSave: () => void;
  onConfigChange: (patch: Partial<ModuleConfig>) => void;
  onPendingCountChange: (n: number) => void;
  /** Only admins get the model list and process baselines; a manager would be refused. */
  isAdmin?: boolean;
}

const FAMILIES = ['haiku', 'sonnet', 'opus'] as const;

function ModelSelect({
  value,
  onChange,
  models,
  loading,
  followLabel,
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
      className={cx(B.select, 'w-full text-[14px] py-[7px]')}
    >
      {followLabel !== undefined && <option value="">{followLabel}</option>}
      {/* Always keep current value as a valid option so the select is never broken */}
      {loading && (
        <>
          {value !== '' && <option value={value}>{value}</option>}
          <option disabled value="__loading">Loading models…</option>
        </>
      )}
      {!loading && models.length === 0 && value !== '' && (
        <option value={value}>{value}</option>
      )}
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
                {group.map(m => (
                  <option key={m.id} value={m.id}>{m.display_name || m.id}</option>
                ))}
              </optgroup>
            );
          })}
          {/* Other: models not matching any named family */}
          {(() => {
            const other = models.filter(m => !FAMILIES.some(f => m.id.toLowerCase().includes(f)));
            if (!other.length) return null;
            return (
              <optgroup key="other" label="Other">
                {other.map(m => (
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

export default function OverviewTab({
  config, configLoaded, retrying, onRetry, stats, saving, saveMsg, onSave, onConfigChange, onPendingCountChange, isAdmin = true,
}: OverviewTabProps) {
  const [models, setModels] = useState<{ id: string; display_name: string }[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);

  // Name the model "follow Core AI" resolves to right now, from the same model
  // list the selects use, so the page never shows a model the job isn't using.
  const coreAiName = config.coreAiModel
    ? (models.find(m => m.id === config.coreAiModel)?.display_name || config.coreAiModel)
    : '';
  const coreAiLabel = coreAiName ? `Follow Core AI model (${coreAiName})` : 'Follow Core AI model';

  useEffect(() => {
    if (!isAdmin) { setModelsLoading(false); return; }
    fetch('/api/anthropic/models')
      .then(r => r.json())
      .then(d => setModels(d.models ?? []))
      .catch(() => setModels([]))
      .finally(() => setModelsLoading(false));
  }, [isAdmin]);

  return (
    <div className="flex flex-col gap-4">
      {/* Module settings */}
      {!configLoaded ? <LoadFailed onRetry={onRetry} retrying={retrying} /> : (
      <Panel title="Module settings" flush>
        <fieldset disabled={!isAdmin} className="contents">
        <ToggleRow
          first
          label="Pulse enabled"
          hint="When off, the classifier and aggregator jobs do not run."
          checked={config.pulseEnabled === 'true'}
          onChange={on => onConfigChange({ pulseEnabled: on ? 'true' : 'false' })}
        />
        {/* A manager is not sent these settings, so showing a switch would show a state nobody read. */}
        {isAdmin && (<>
        <ToggleRow
          label="Session descriptions"
          hint={<>One AI-written sentence saying what a piece of work was, in Best work this week and New ways of working, written by the Core AI model from the session&apos;s scrubbed prompts. Admins and managers see everyone&apos;s; each person sees their own. Off stops new descriptions and hides existing ones.</>}
          checked={config.pulseSessionDescriptionsEnabled !== 'false'}
          onChange={on => onConfigChange({ pulseSessionDescriptionsEnabled: on ? 'true' : 'false' })}
        />
        <ToggleRow
          label="Did the AI's answers work first time?"
          hint={<>The Core AI model reads the start of each Claude Code, Claude Cowork, ChatGPT and Codex answer and what the person asked next. It says whether the answer worked first time and, if not, why. Shown on the Work Pulse and Developer Pulse overviews and on each person&apos;s page. Turning it off stops new judgements and hides the panels.</>}
          checked={config.replyOutcomesEnabled !== 'false'}
          onChange={on => onConfigChange({ replyOutcomesEnabled: on ? 'true' : 'false' })}
        />
        <ToggleRow
          label="Classify ChatGPT prompts"
          hint={<>The classifier judges ChatGPT Chat and ChatGPT Work prompts from OpenAI&apos;s Compliance API the same way as Claude prompts, using your Claude connection and the classifier model below, so Work Pulse can show how deeply people hand work to ChatGPT. Off stops new ChatGPT prompts being judged; those already judged stay. Applies once ChatGPT prompts arrive.</>}
          checked={config.pulseClassifyChatgpt !== 'false'}
          onChange={on => onConfigChange({ pulseClassifyChatgpt: on ? 'true' : 'false' })}
        />
        <ToggleRow
          label="Show Claude in Office and Google"
          hint={<>The Office and Google rows in Which products are people using? on the Work Pulse overview, and the Claude in Office and Google (estimate) panel on FinOps, comparing Cowork with Claude in Excel, Word, PowerPoint, Outlook and Google Sheets, Docs and Slides. Turn off if your organisation uses neither. Off only hides them: any activity that arrives is still stored and counted.</>}
          checked={config.claudeInOfficeShown !== 'false'}
          onChange={on => onConfigChange({ claudeInOfficeShown: on ? 'true' : 'false' })}
        />
        <ToggleRow
          label="Human time vs AI time"
          hint={<>For each Claude Cowork session and ChatGPT conversation in the top two tiers, an AI estimate of how long the same result would take by hand, shown beside the measured time with AI on Work Pulse. A ChatGPT conversation&apos;s time is measured from the times of its prompts and replies. The weekly digest, Highlights, Reports and the Metrics Connector carry the Claude Cowork figures, and the ChatGPT figures while ChatGPT is shown. Code has its own switch on Admin → Developer Pulse. Admins and managers see everyone&apos;s; each person sees their own. Off stops new estimates and hides the figures.</>}
          checked={config.humanTimeEnabled === 'true'}
          onChange={on => onConfigChange({ humanTimeEnabled: on ? 'true' : 'false' })}
        />
        </>)}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 px-4 py-3.5 border-t border-[#F2F2F2]">
          <Field label="Classifier model" hint="Used for batch classification every 5 minutes.">
            <ModelSelect
              value={config.pulseClassifierModel}
              onChange={v => onConfigChange({ pulseClassifierModel: v })}
              models={models}
              loading={modelsLoading}
            />
          </Field>
          <Field
            label="Organisation briefing model"
            hint="Used for the CIO and department briefings and use-case impact summaries. Developer Pulse briefings use it too unless Admin → Developer Pulse sets its own."
          >
            <ModelSelect
              value={config.pulseBriefingModel}
              onChange={v => onConfigChange({ pulseBriefingModel: v })}
              models={models}
              loading={modelsLoading}
            />
          </Field>
          <Field
            label="Personal briefing model"
            hint={<>Used for each person&apos;s weekly briefing, one per active user. Following the Core AI model means it changes whenever Core AI is changed on Admin → System.</>}
          >
            <ModelSelect
              value={config.pulseUserBriefingModel}
              onChange={v => onConfigChange({ pulseUserBriefingModel: v })}
              models={models}
              loading={modelsLoading}
              followLabel={coreAiLabel}
            />
          </Field>
        </div>
        </fieldset>
        <div className="flex items-center gap-3 px-4 py-3 border-t border-[#F2F2F2]">
          {isAdmin ? (
            <>
              <button type="button" onClick={onSave} disabled={saving} className={B.primary}>
                {saving ? 'Saving...' : 'Save'}
              </button>
              <SaveMsg msg={saveMsg} />
            </>
          ) : <Muted>Only an admin can change these settings.</Muted>}
        </div>
      </Panel>
      )}

      {/* Stats */}
      {stats ? (
        <Panel title="Module status" flush>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 [&>*]:border-[#EAEAEA] [&>*]:border-t [&>*]:border-l -mt-px -ml-px">
            {[
              { label: 'Classified, total', value: stats.classifiedTotal },
              { label: 'Classified, last 7 days', value: stats.classifiedThisWeek },
              { label: 'Failed classifications', value: stats.failedTotal },
              { label: 'Briefings generated', value: stats.briefingsTotal },
              { label: 'Pulse events', value: stats.eventsTotal },
            ].map(s => (
              <Figure key={s.label} label={s.label} value={s.value.toLocaleString('en-GB')} />
            ))}
          </div>
        </Panel>
      ) : <Panel title="Module status"><Muted>{LOAD_FAILED}</Muted></Panel>}

      {/* On-demand briefings */}
      <Panel title="Generate briefings now" subtitle="Briefings are generated automatically. Use these controls to regenerate immediately." flush>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex-1 min-w-0">
            <p className="m-0 text-[14px] font-medium text-[#0A0A0A]">All user briefings</p>
            <p className="m-0 text-[13px] text-[#8F8F8F]">Regenerate for every user active in the past 7 days.</p>
          </div>
          <GenerateBriefingButton type="all_users" label="Generate all" />
        </div>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-t border-[#F2F2F2]">
          <div className="flex-1 min-w-0">
            <p className="m-0 text-[14px] font-medium text-[#0A0A0A]">CIO intelligence briefing</p>
            <p className="m-0 text-[13px] text-[#8F8F8F]">Regenerate the organisation-level monthly briefing.</p>
          </div>
          <GenerateBriefingButton type="cio" label="Generate CIO briefing" />
        </div>
      </Panel>

      {/* New ways of working to review */}
      <CapabilityQueue onCountChange={onPendingCountChange} isAdmin={isAdmin} />

      {/* PSR baselines */}
      <PsrBaselines isAdmin={isAdmin} />
    </div>
  );
}
