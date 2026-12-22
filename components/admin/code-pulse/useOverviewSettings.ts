// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The settings on the Overview tab of the Developer Pulse admin page: loading and saving.
import { useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { effectiveCodeHumanTime } from '@/lib/pulse/human-time';
import { getJson } from '@/components/admin/load-settings';

/** The stored intended shares as text for the boxes. A bad or missing value leaves every box empty. */
function readTargets(raw: unknown): Record<string, string> {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj ?? {})) {
      const n = Number(v);
      if (v !== null && v !== '' && Number.isFinite(n)) out[k] = String(Math.round(n));
    }
    return out;
  } catch {
    return {};
  }
}

interface ClassifierData {
  enabled: boolean;
  model: string;
  includePrompt: boolean;
  briefings: number;
  /** The live rubric, so the intended-share panel lists the kinds of work the classifier actually uses. */
  config?: { workTypes?: Array<{ name: string; description: string }> };
}

export function useOverviewSettings() {
  const { showToast } = useToast();
  const [clf, setClf] = useState<ClassifierData | null>(null);
  const [clfEnabled, setClfEnabled] = useState(true);
  const [clfModel, setClfModel] = useState('claude-haiku-5-5');
  const [clfIncludePrompt, setClfIncludePrompt] = useState(true);
  const [briefingModel, setBriefingModel] = useState('');
  const [humanTimeCode, setHumanTimeCode] = useState<boolean | null>(null);
  const [classifyCodex, setClassifyCodex] = useState(true);
  // The intended share of sessions per kind of work (config key codeEffortTargets).
  // Held as text so a box can be left empty, which means no target for that kind.
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [targetsBusy, setTargetsBusy] = useState(false);
  // The organisation briefing model a blank Code briefing model falls back to
  // (getOrgBriefingModel) — named on the page so it never shows a guess.
  const [orgBriefingModel, setOrgBriefingModel] = useState('');
  const [clfBusy, setClfBusy] = useState(false);
  // The Overview forms need both of these loaded, so Save never writes the starting values.
  const [clfLoaded, setClfLoaded] = useState(false);
  const [configLoaded, setConfigLoaded] = useState(false);

  const loadClassifier = () =>
    getJson<ClassifierData>('/api/pulse/code/classifier')
      .then(d => {
        setClf(d);
        // The route answers with a blank model when it could not read these settings.
        if (!d.model) return;
        setClfEnabled(d.enabled);
        setClfModel(d.model);
        setClfIncludePrompt(d.includePrompt);
        setClfLoaded(true);
      })
      .catch(() => {});

  const loadConfig = () =>
    getJson<Record<string, string | undefined>>('/api/config')
      .then(d => {
        setBriefingModel(d.codeBriefingModel ?? ''); setOrgBriefingModel(d.pulseBriefingModel ?? '');
        setHumanTimeCode(effectiveCodeHumanTime(d.humanTimeCodeEnabled, d.humanTimeEnabled));
        setClassifyCodex(d.codeClassifyCodex !== 'false');
        setTargets(readTargets(d.codeEffortTargets));
        setConfigLoaded(true);
      })
      .catch(() => {});

  const handleTargetsSave = async () => {
    setTargetsBusy(true);
    try {
      const kept: Record<string, number> = {};
      for (const [name, text] of Object.entries(targets)) {
        const n = Number(text);
        if (text.trim() !== '' && Number.isFinite(n)) kept[name] = Math.round(n);
      }
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Nothing set is stored blank, so the key reads as unset rather than as an empty rule.
        body: JSON.stringify({ codeEffortTargets: Object.keys(kept).length === 0 ? '' : JSON.stringify(kept) }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || 'Save failed');
      // The route drops a value it will not store rather than failing, so a save that
      // changed nothing must not report success.
      const dropped = (out.ignored as Array<{ key: string }> | undefined)?.some(i => i.key === 'codeEffortTargets');
      if (dropped) throw new Error('Not saved. Reload the page and try again.');
      showToast('Intended shares saved', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setTargetsBusy(false);
    }
  };

  const handleClassifierSave = async () => {
    setClfBusy(true);
    try {
      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          codeClassifierEnabled: String(clfEnabled),
          codeClassifierModel: clfModel,
          codeClassifierIncludePrompt: String(clfIncludePrompt),
          codeClassifyCodex: String(classifyCodex),
          codeBriefingModel: briefingModel,
          // Code's own human-time switch; once saved it no longer follows Cowork's.
          ...(humanTimeCode !== null ? { humanTimeCodeEnabled: humanTimeCode ? 'true' : 'false' } : {}),
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      showToast('Classifier settings saved', 'success');
      loadClassifier();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setClfBusy(false);
    }
  };

  const settingsLoaded = clfLoaded && configLoaded;

  return {
    clf, clfEnabled, setClfEnabled, clfModel, setClfModel, clfIncludePrompt, setClfIncludePrompt,
    briefingModel, setBriefingModel, humanTimeCode, setHumanTimeCode, classifyCodex, setClassifyCodex,
    targets, setTargets, targetsBusy, orgBriefingModel, clfBusy, settingsLoaded, loadClassifier, loadConfig,
    handleTargetsSave, handleClassifierSave,
  };
}
