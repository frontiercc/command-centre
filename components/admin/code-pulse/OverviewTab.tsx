// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Overview tab: module settings, intended shares and module status.
import { DEFAULT_CODE_CLASSIFIER_CONFIG } from '@/lib/pulse/code/classifier-prompt';
import { codeWorkTypeLabel } from '@/lib/pulse/code/work-type-labels';
import { Panel, Figure, Muted, B, cx, LOAD_FAILED } from '@/components/precision/ui';
import { ToggleRow, Field } from '@/components/admin/precision-admin';
import { LoadFailed } from '@/components/admin/load-settings';
import ModelSelect from './ModelSelect';
import { PanelActions, PanelFigures } from './parts';
import type { GithubData } from './useGithubOverlay';
import type { useOverviewSettings } from './useOverviewSettings';

export default function OverviewTab({ settings, data, models, modelsLoading, retryLoad, retrying }: {
  settings: ReturnType<typeof useOverviewSettings>; data: GithubData | null;
  models: { id: string; display_name: string }[]; modelsLoading: boolean;
  retryLoad: (loads: Array<() => Promise<void>>) => void; retrying: boolean;
}) {
  const {
    clf, clfEnabled, setClfEnabled, clfModel, setClfModel, clfIncludePrompt, setClfIncludePrompt,
    briefingModel, setBriefingModel, humanTimeCode, setHumanTimeCode, classifyCodex, setClassifyCodex,
    targets, setTargets, targetsBusy, orgBriefingModel, clfBusy, settingsLoaded, loadClassifier, loadConfig,
    handleTargetsSave, handleClassifierSave,
  } = settings;

  return (
    <div className="flex flex-col gap-4">
      {!settingsLoaded && <LoadFailed onRetry={() => retryLoad([loadClassifier, loadConfig])} retrying={retrying} />}

      {/* Module settings */}
      {settingsLoaded && <Panel title="Module settings" flush>
        <ToggleRow
          first
          label="Session classifier enabled"
          hint="The AI-judged layer: work types and session tiers from telemetry digests. When off, Work Mix and journey grids disappear and Developer Pulse is fully deterministic."
          checked={clfEnabled}
          onChange={setClfEnabled}
        />
        {humanTimeCode !== null && (
          <ToggleRow
            label="Human time vs AI time · Code"
            hint="For each Code session in the top two tiers, an AI estimate of how long an experienced engineer would take by hand, shown beside the measured Claude time on Developer Pulse, and in the weekly digest, Highlights, Reports and the Metrics Connector. Independent of the Cowork switch on Admin → Work Pulse. Off stops new Code estimates and hides the Code figures."
            checked={humanTimeCode}
            onChange={setHumanTimeCode}
          />
        )}
        <ToggleRow
          label="Classify Codex sessions"
          hint={<>The classifier judges Codex sessions from OpenAI&apos;s Compliance API the same way as Claude Code sessions, using the Anthropic API key and the classifier model below, so Work mix and the delegation journey cover Codex too. With Include first prompt on, a Codex session&apos;s first prompt is sent as well. Off stops new Codex sessions being judged; those already judged stay. Applies once Codex sessions arrive.</>}
          checked={classifyCodex}
          onChange={setClassifyCodex}
        />
        <ToggleRow
          label="Include first prompt"
          hint="Adds the session's first prompt as intent context for classification. Turn off for a metadata-only privacy posture."
          checked={clfIncludePrompt}
          onChange={setClfIncludePrompt}
        />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 px-4 py-4 border-t border-[#F2F2F2]">
          <Field label="Classifier model" hint="Classifies ended sessions (idle 30+ minutes) every 30 minutes.">
            <ModelSelect value={clfModel} onChange={setClfModel} models={models} loading={modelsLoading} />
          </Field>
          <Field
            label="Briefing model"
            hint="Model for the weekly Developer Pulse briefing. Leave on the organisation briefing model (set on Admin → Work Pulse), or pick one for Developer Pulse only."
          >
            <ModelSelect
              value={briefingModel}
              onChange={setBriefingModel}
              models={models}
              loading={modelsLoading}
              followLabel={(() => {
                const name = orgBriefingModel
                  ? (models.find(m => m.id === orgBriefingModel)?.display_name || orgBriefingModel)
                  : '';
                return name ? `Use organisation briefing model (${name})` : 'Use organisation briefing model';
              })()}
            />
          </Field>
        </div>
        <PanelActions>
          <button type="button" onClick={handleClassifierSave} disabled={clfBusy} className={B.primary}>
            {clfBusy ? 'Saving...' : 'Save'}
          </button>
        </PanelActions>
      </Panel>}

      {/* Intended share per kind of work: the line Team Coaching reads a team against. */}
      {settingsLoaded && (() => {
        const workTypes = clf?.config?.workTypes?.length
          ? clf.config.workTypes
          : DEFAULT_CODE_CLASSIFIER_CONFIG.workTypes;
        const set = workTypes
          .map(w => Number(targets[w.name]))
          .filter(n => Number.isFinite(n));
        const total = set.reduce((a, n) => a + n, 0);
        return (
          <Panel
            title="Intended share per kind of work"
            subtitle="Team Coaching reads each team against these"
            flush
          >
            <p className="m-0 px-4 py-3 text-[13px] text-[#666666] leading-5 border-b border-[#F2F2F2]">
              The share of a team&apos;s sessions you intend each kind of work to take. A team five points or
              more away from one of these gets an action on its coaching plan. Leave a box empty for a kind you
              are not steering, and it is left out. The kinds come from the rubric on the Tiers tab.
            </p>
            <div className="px-4 py-3 flex flex-col gap-2.5">
              {workTypes.map(w => {
                // The label already restates the rubric's definition, so the definition
                // itself is not repeated under it here; the Tiers tab is where it is edited.
                const label = codeWorkTypeLabel(w.name, w.description);
                return (
                  <div key={w.name} className="grid grid-cols-[minmax(0,1fr)_96px] gap-3 items-center">
                    <span className="min-w-0 text-[14px] text-[#0A0A0A] leading-5">{label}</span>
                    <span className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={1}
                        inputMode="numeric"
                        value={targets[w.name] ?? ''}
                        onChange={e => setTargets(t => ({ ...t, [w.name]: e.target.value }))}
                        aria-label={`Intended share for ${label}`}
                        className={cx(B.input, 'w-[64px] text-right tabular-nums')}
                      />
                      <span className="text-[13px] text-[#8F8F8F]">%</span>
                    </span>
                  </div>
                );
              })}
            </div>
            <PanelActions>
              <button type="button" onClick={handleTargetsSave} disabled={targetsBusy} className={B.primary}>
                {targetsBusy ? 'Saving...' : 'Save'}
              </button>
              <Muted>
                {set.length === 0
                  ? 'Nothing set, so Team Coaching does not compare effort with intent.'
                  : `${set.length} of ${workTypes.length} set, adding up to ${total}%.${total === 100 ? '' : ' They do not have to add up to 100, but a team is read against each one on its own.'}`}
              </Muted>
            </PanelActions>
          </Panel>
        );
      })()}

      {/* Module status */}
      {clf && data ? (
        <Panel title="Module status" flush>
          <PanelFigures cols={3}>
            <Figure label="Briefings generated" value={String(clf.briefings)} />
            <Figure label="Repos mapped to GitHub" value={String(data.mappings.length)} />
            <Figure
              label="Last GitHub sync"
              value={
                <span className="text-[14px] leading-5 font-medium tracking-normal">
                  {data.lastSync ? new Date(data.lastSync).toLocaleString() : 'Never'}
                </span>
              }
            />
          </PanelFigures>
        </Panel>
      ) : <Panel title="Module status"><Muted>{LOAD_FAILED}</Muted></Panel>}
    </div>
  );
}
