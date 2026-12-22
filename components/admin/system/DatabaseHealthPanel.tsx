// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: database size, row counts and the last retention cleanup.
import { Panel, Figure, Muted, LOAD_FAILED } from '@/components/precision/ui';

export default function DatabaseHealthPanel({ dbStats }: { dbStats: Record<string, unknown> | null }) {
  return (
    <Panel title="Database health" subtitle="Read-only database health metrics." flush>
      {dbStats ? (
        <>
          <div className="overflow-hidden">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 -mr-px -mb-px [&>*]:border-[#EAEAEA] [&>*]:border-r [&>*]:border-b">
              <Figure label="Database size" value={(Number(dbStats.fileSizeBytes) / 1024 / 1024).toFixed(2)} unit="MB" />
              <Figure label="Users" value={String(dbStats.userCount)} />
              <Figure label="Chat prompts" value={Number(dbStats.chatCount).toLocaleString()} />
              <Figure label="Code messages" value={Number(dbStats.codeCount).toLocaleString()} />
              <Figure label="Cowork messages" value={Number(dbStats.coworkOnlyCount).toLocaleString()} />
              {(Number(dbStats.chatgptCount) > 0 || Number(dbStats.codexCount) > 0) && (<>
                <Figure label="ChatGPT messages" value={Number(dbStats.chatgptCount).toLocaleString()} />
                <Figure label="Codex messages" value={Number(dbStats.codexCount).toLocaleString()} />
              </>)}
              <Figure label="OTel events" value={Number(dbStats.otelCount).toLocaleString()} />
              <Figure label="Compliance events" value={Number(dbStats.complianceCount).toLocaleString()} />
            </div>
          </div>
          <div className="px-4 py-3 border-t border-[#EAEAEA] flex flex-col gap-1 text-[13px] text-[#666666]">
            <span>
              Last retention cleanup:{' '}
              <span className="text-[#0A0A0A]">
                {dbStats.retentionLastRun
                  ? new Date(String(dbStats.retentionLastRun)).toLocaleString()
                  : 'Never'}
              </span>
            </span>
            {!!dbStats.retentionLastResult && (
              <span>
                Last cleanup result:{' '}
                <span className="font-mono text-[#0A0A0A] break-words">
                  {(() => {
                    const r = dbStats.retentionLastResult as Record<string, unknown>;
                    return `${r.mode}: cowork=${r.cowork_rows_affected}, otel=${r.otel_rows_affected}, compliance=${r.compliance_rows_affected}, chat=${r.chat_rows_affected ?? 0}, error=${r.error_rows_affected ?? 0}`;
                  })()}
                </span>
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="p-4"><Muted>{LOAD_FAILED}</Muted></div>
      )}
    </Panel>
  );
}
