// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin: the module's own figures, for admins and managers.
import { Panel, Figure, Muted, LOAD_FAILED } from '@/components/precision/ui';
import { PanelFigures } from './parts';
import type { GithubData } from './useGithubOverlay';

export default function ModuleStatus({ briefings, data }: { briefings: number | null; data: GithubData | null }) {
  if (briefings === null || !data) return <Panel title="Module status"><Muted>{LOAD_FAILED}</Muted></Panel>;
  return (
    <Panel title="Module status" flush>
      <PanelFigures cols={3}>
        <Figure label="Briefings generated" value={String(briefings)} />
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
  );
}
