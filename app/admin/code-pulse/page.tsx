// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin. Holds the tab and what the Overview and GitHub tabs load, so unsaved edits there
// survive a change of tab; the tabs are in components/admin/code-pulse.
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import CodeClassifierTab from '@/components/pulse/admin/CodeClassifierTab';
import CodeClassifierHealthTab from '@/components/pulse/admin/CodeClassifierHealthTab';
import { PageBody, Tabs } from '@/components/precision/ui';
import FrameworkAdminPanel from '@/components/admin/code-pulse/FrameworkAdminPanel';
import GithubTab from '@/components/admin/code-pulse/GithubTab';
import HealthPanel from '@/components/admin/code-pulse/HealthPanel';
import OverviewTab from '@/components/admin/code-pulse/OverviewTab';
import RatesPanel from '@/components/admin/code-pulse/RatesPanel';
import ValueCalibrationsPanel from '@/components/admin/code-pulse/ValueCalibrationsPanel';
import { useGithubOverlay } from '@/components/admin/code-pulse/useGithubOverlay';
import { useOverviewSettings } from '@/components/admin/code-pulse/useOverviewSettings';

type Tab = 'overview' | 'github' | 'value' | 'framework' | 'rates' | 'data-quality' | 'classifier-health' | 'tiers';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'github', label: 'GitHub overlay' },
  { id: 'value', label: 'Value' },
  { id: 'framework', label: 'Framework' },
  { id: 'rates', label: 'Rates' },
  { id: 'data-quality', label: 'Data quality' },
  { id: 'tiers', label: 'Tiers' },
  { id: 'classifier-health', label: 'Classifier health' },
];

function CodePulseAdminContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const rawTab = searchParams.get('tab');
  const activeTab = rawTab === 'health' ? 'data-quality'
    : rawTab === 'classifier' ? 'tiers'
    : (rawTab as Tab) || 'overview';
  const setTab = (tab: Tab) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set('tab', tab);
    router.push(`/admin/code-pulse?${params.toString()}`);
  };

  const github = useGithubOverlay();
  const settings = useOverviewSettings();
  const [models, setModels] = useState<{ id: string; display_name: string }[]>([]);
  const [modelsLoading, setModelsLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [prefillModel, setPrefillModel] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  // Data Quality tab's "Add rate" deep-links here with ?tab=rates&model=<id>.
  const handleAddRate = (model: string) => {
    setPrefillModel(model);
    setTab('rates');
  };

  const retryLoad = (loads: Array<() => Promise<void>>) => {
    setRetrying(true);
    Promise.all(loads.map(run => run())).finally(() => setRetrying(false));
  };

  useEffect(() => {
    // Each load handles its own failure, so one failing does not affect the others.
    Promise.all([github.load(), settings.loadClassifier(), settings.loadConfig()]).finally(() => setLoading(false));
    fetch('/api/anthropic/models')
      .then(r => r.json())
      .then(d => setModels(d.models ?? []))
      .catch(() => setModels([]))
      .finally(() => setModelsLoading(false));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (loading) return (
    <>
      <TopBar title="Developer Pulse admin" subtitle="Judged-layer configuration, GitHub overlay, and module status" />
      <LoadingSpinner />
    </>
  );

  return (
    <>
      <TopBar title="Developer Pulse admin" subtitle="Judged-layer configuration, GitHub overlay, and module status" />
      <PageBody>

        <Tabs
          label="Developer Pulse admin"
          tabs={TABS.map(tab => ({ value: tab.id, label: tab.label }))}
          value={activeTab as Tab}
          onChange={setTab}
        />

        {activeTab === 'overview' && (
          <OverviewTab
            settings={settings}
            data={github.data}
            models={models}
            modelsLoading={modelsLoading}
            retryLoad={retryLoad}
            retrying={retrying}
          />
        )}

        {activeTab === 'value' && <ValueCalibrationsPanel />}

        {activeTab === 'framework' && <FrameworkAdminPanel />}

        {activeTab === 'rates' && <RatesPanel prefillModel={prefillModel} />}

        {activeTab === 'data-quality' && <HealthPanel onAddRate={handleAddRate} />}

        {activeTab === 'classifier-health' && <CodeClassifierHealthTab />}

        {activeTab === 'tiers' && <CodeClassifierTab />}

        {activeTab === 'github' && <GithubTab github={github} retryLoad={retryLoad} retrying={retrying} />}

      </PageBody>
    </>
  );
}

export default function CodePulseAdminPage() {
  return (
    <Suspense fallback={<LoadingSpinner />}>
      <CodePulseAdminContent />
    </Suspense>
  );
}
