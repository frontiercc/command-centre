// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System. Loads what the panels need, then each panel (components/admin/system) looks after its own fields and saving.
import { useEffect, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import HighlightsCard from '@/components/admin/HighlightsCard';
import SystemHealthCard from '@/components/admin/SystemHealthCard';
import { PageBody, B } from '@/components/precision/ui';
import { getJson, LoadFailed } from '@/components/admin/load-settings';
import CoreAiModelPanel from '@/components/admin/system/CoreAiModelPanel';
import DatabaseHealthPanel from '@/components/admin/system/DatabaseHealthPanel';
import DiagnosticsPanel from '@/components/admin/system/DiagnosticsPanel';
import DigestPanel from '@/components/admin/system/DigestPanel';
import FinOpsPanel from '@/components/admin/system/FinOpsPanel';
import GeneralPanel from '@/components/admin/system/GeneralPanel';
import MetricsConnectorPanel, { type ConnectorToken } from '@/components/admin/system/MetricsConnectorPanel';
import { endpointsAt, type ConnectorEndpoints } from '@/components/admin/system/connector-endpoints';
import SupportPanel from '@/components/admin/system/SupportPanel';
import { useDigestSettings } from '@/components/admin/system/useDigestSettings';
import type { LoadedConfig } from '@/components/admin/security/parts';
import packageJson from '@/package.json';

const REPO_URL = 'https://github.com/frontiercc/command-centre';

export default function SystemPage() {
  const [dbStats, setDbStats] = useState<Record<string, unknown> | null>(null);
  const [loading, setLoading] = useState(true);
  // Each form stays hidden until its own settings have loaded, so Save never writes the starting values.
  const [config, setConfig] = useState<LoadedConfig | null>(null);
  const [settingsRetrying, setSettingsRetrying] = useState(false);
  const [aiModels, setAiModels] = useState<{ id: string; display_name: string }[]>([]);
  const [aiModelsLoading, setAiModelsLoading] = useState(true);
  const digest = useDigestSettings();

  // Metrics Connector state
  const [connectorTokens, setConnectorTokens] = useState<ConnectorToken[]>([]);
  const [connectorEndpoints, setConnectorEndpoints] = useState<ConnectorEndpoints | null>(null);
  const [connectorLoading, setConnectorLoading] = useState(true);
  const [connectorFailed, setConnectorFailed] = useState(false);

  const loadConnectorTokens = () => {
    setConnectorLoading(true);
    getJson<{ tokens: ConnectorToken[]; endpoints: ConnectorEndpoints }>('/api/admin/connector-tokens')
      .then(data => {
        setConnectorTokens(data.tokens || []);
        setConnectorEndpoints(data.endpoints ? endpointsAt(data.endpoints, window.location.origin) : null);
        setConnectorFailed(false);
      })
      .catch(() => setConnectorFailed(true))
      .finally(() => setConnectorLoading(false));
  };

  const loadSettings = () =>
    getJson<LoadedConfig>('/api/config')
      .then(setConfig)
      .catch(console.error);

  const retrySettings = () => {
    setSettingsRetrying(true);
    loadSettings().finally(() => setSettingsRetrying(false));
  };

  useEffect(() => {
    const loadStats = getJson('/api/db/stats').then(setDbStats).catch(console.error);

    // Each load handles its own failure, so one failing does not affect the others.
    Promise.all([loadSettings(), digest.loadDigestConfig(), loadStats]).finally(() => setLoading(false));

    loadConnectorTokens();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetch('/api/anthropic/models')
      .then((r) => r.json())
      .then((d) => setAiModels(d.models ?? []))
      .catch(() => setAiModels([]))
      .finally(() => setAiModelsLoading(false));
  }, []);

  if (loading) return (
    <>
      <TopBar title="System" subtitle="General configuration, diagnostics, and support" />
      <LoadingSpinner />
    </>
  );

  return (
    <>
      <TopBar title="System" subtitle="General configuration, diagnostics, and support" />
      <PageBody>

        <p className="m-0 text-[13px] text-[#4D4D4D]">
          Frontier Command Centre {packageJson.version} · Open source ·{' '}
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={B.link}>GitHub</a> ·{' '}
          <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer" className={B.link}>Report an issue</a>
        </p>

        <SystemHealthCard />

        {!config && <LoadFailed onRetry={retrySettings} retrying={settingsRetrying} />}

        {/* General */}
        {config && <GeneralPanel config={config} />}

        {/* Core AI model */}
        {config && <CoreAiModelPanel config={config} aiModels={aiModels} aiModelsLoading={aiModelsLoading} />}

        {/* FinOps */}
        {config && <FinOpsPanel config={config} />}

        {/* Weekly Digest */}
        <DigestPanel digest={digest} />

        <HighlightsCard />

        {/* Metrics Connector */}
        <MetricsConnectorPanel
          connectorTokens={connectorTokens}
          connectorEndpoints={connectorEndpoints}
          connectorLoading={connectorLoading}
          connectorFailed={connectorFailed}
          loadConnectorTokens={loadConnectorTokens}
        />

        {/* Support */}
        <SupportPanel />

        {/* Database Health */}
        <DatabaseHealthPanel dbStats={dbStats} />

        {/* Diagnostics */}
        <DiagnosticsPanel />

      </PageBody>
    </>
  );
}
