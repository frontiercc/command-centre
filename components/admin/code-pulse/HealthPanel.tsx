// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Developer Pulse admin, Data quality tab: pricing coverage, identity and the pipeline.
import { useEffect, useState } from 'react';
import { tokensText } from '@/lib/ui/tokens';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { Panel, Figure, Tag, Pill, Notice, Muted, B, cx, LOAD_FAILED } from '@/components/precision/ui';
import { PanelFigures, inlineCode } from './parts';

interface CodeHealth {
  unpricedModels: Array<{ model: string; sessions: number; totalTokens: number; cachedTokens: number }>;
  estimatedModels: Array<{ model: string; sessions: number }>;
  unattributedOtel: { rows: number; distinctEmails: number };
  orphanSessions: number;
  malformedModelsJson: number;
  aggregatorLastRun: string | null;
  lastOtelIngest: number | null;
  lastMetaIngest: number | null;
  /** Codex's latest record, once OpenAI is connected; null otherwise. */
  codex?: { lastRecordAt: number | null } | null;
}

function StalenessChip({ timestamp, warnAfterHours }: { timestamp: number | string | null; warnAfterHours: number }) {
  if (timestamp === null) {
    return <Pill>Never</Pill>;
  }
  const ms = typeof timestamp === 'number' ? timestamp * 1000 : new Date(timestamp).getTime();
  const ageHours = (Date.now() - ms) / (1000 * 60 * 60);
  const stale = ageHours > warnAfterHours;
  return (
    <Pill tone={stale ? 'warn' : 'good'}>
      <span className="tabular-nums">{new Date(ms).toLocaleString()}</span>
    </Pill>
  );
}

export default function HealthPanel({ onAddRate }: { /** Absent for a viewer who cannot change rates. */ onAddRate?: (model: string) => void }) {
  const [health, setHealth] = useState<CodeHealth | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch('/api/pulse/code/health')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(setHealth)
      .catch(() => setFailed(true));
  }, []);

  if (!health) return failed ? <Panel title="Data quality"><Muted>{LOAD_FAILED}</Muted></Panel> : <LoadingSpinner />;

  const allClear = health.unpricedModels.length === 0
    && health.estimatedModels.length === 0
    && health.unattributedOtel.rows === 0
    && health.orphanSessions === 0
    && health.malformedModelsJson === 0;

  if (allClear) {
    return (
      <Notice tone="success">
        All clear: every model priced, every metric attributed.
      </Notice>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Pricing coverage */}
      <Panel
        title="Pricing coverage"
        subtitle="Models seen in the last 30 days with no price (unpriced), or priced only by matching a Bedrock or Vertex model ID to its Anthropic model (estimated at Anthropic list rate)."
        flush
      >
        {health.unpricedModels.length === 0 && health.estimatedModels.length === 0 && (
          <div className="px-4 py-3"><Muted>Every model seen in the last 30 days is priced exactly.</Muted></div>
        )}

        {health.unpricedModels.map((m, i) => (
          <div key={m.model} className={cx('flex items-center gap-3 px-4 py-2.5', i > 0 && 'border-t border-[#F2F2F2]')}>
            <div className="min-w-0 flex-1 flex flex-col gap-0.5">
              <span className="flex items-center gap-2 min-w-0">
                <span className="text-[14px] font-medium text-[#0A0A0A] font-mono truncate">{m.model}</span>
                <Tag tone="warn">Unpriced</Tag>
              </span>
              <span className="text-[13px] text-[#8F8F8F] tabular-nums">
                {m.sessions} session{m.sessions === 1 ? '' : 's'} · {tokensText(m.totalTokens, m.cachedTokens, n => n.toLocaleString('en-GB'))} · unpriced
              </span>
            </div>
            {onAddRate && <button type="button" onClick={() => onAddRate(m.model)} className={cx(B.secondary, 'shrink-0')}>
              Add rate
            </button>}
          </div>
        ))}
        {health.estimatedModels.map((m, i) => (
          <div
            key={m.model}
            className={cx('flex items-center gap-3 px-4 py-2.5', (i > 0 || health.unpricedModels.length > 0) && 'border-t border-[#F2F2F2]')}
          >
            <div className="min-w-0 flex-1 flex flex-col gap-0.5">
              <span className="flex items-center gap-2 min-w-0">
                <span className="text-[14px] font-medium text-[#0A0A0A] font-mono truncate">{m.model}</span>
                <Tag tone="judged">Estimate</Tag>
              </span>
              <span className="text-[13px] text-[#8F8F8F] tabular-nums">
                {m.sessions} session{m.sessions === 1 ? '' : 's'} · estimated at Anthropic list rate: add exact provider ID for real cost
              </span>
            </div>
            {onAddRate && <button type="button" onClick={() => onAddRate(m.model)} className={cx(B.secondary, 'shrink-0')}>
              Add rate
            </button>}
          </div>
        ))}
      </Panel>

      {/* Identity */}
      <Panel
        title="Identity"
        subtitle="OTel metric data points from the last 30 days with no resolvable user identity."
        flush
      >
        <Figure
          label="Data points with no user"
          value={health.unattributedOtel.rows}
          tone={health.unattributedOtel.rows > 0 ? 'warn' : 'neutral'}
          sub={health.unattributedOtel.rows > 0 ? (
            <>
              These rows have no matching <code className={inlineCode}>users</code> row for the reporting
              email. Check that the developer&apos;s email is enrolled, or map it under user management.
            </>
          ) : undefined}
        />
      </Panel>

      {/* Pipeline */}
      <Panel
        title="Pipeline"
        subtitle="Ingestion and aggregation health: silent skips, malformed rows, and freshness of each stage."
        flush
      >
        <PanelFigures cols={2}>
          <Figure
            label="Orphan sessions (30d)"
            value={health.orphanSessions}
            tone={health.orphanSessions > 0 ? 'warn' : 'neutral'}
          />
          <Figure
            label="Malformed models_json (30d)"
            value={health.malformedModelsJson}
            tone={health.malformedModelsJson > 0 ? 'warn' : 'neutral'}
          />
        </PanelFigures>
        {([
          { label: 'Aggregator last run', ts: health.aggregatorLastRun, warn: 2 },
          { label: 'Last OTel ingest', ts: health.lastOtelIngest, warn: 2 },
          { label: 'Last meta ingest', ts: health.lastMetaIngest, warn: 26 },
          // Codex (OpenAI export files, read on the OpenAI sync's interval), once OpenAI is connected.
          ...(health.codex ? [{ label: 'Last Codex record', ts: health.codex.lastRecordAt, warn: 26 }] : []),
        ] as const).map(r => (
          <div key={r.label} className="flex items-center justify-between gap-3 px-4 py-2.5 border-t border-[#F2F2F2]">
            <span className="text-[14px] text-[#333333]">{r.label}</span>
            <StalenessChip timestamp={r.ts} warnAfterHours={r.warn} />
          </div>
        ))}
      </Panel>
    </div>
  );
}
