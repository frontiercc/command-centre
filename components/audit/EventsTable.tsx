// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Audit Log's table of events, with Load more under it.
import { Panel, PanelFoot, Tag, Dot, T, B, SEVERITY_COLOR } from '@/components/precision/ui';
import { flagSeverity, isFullyDismissed } from '@/lib/pii/flag-severity';
import { PRODUCT_LABEL, productFullName, type WorkProduct } from '@/lib/pulse/cowork/products';
import { isOpenAiSource } from '@/lib/openai/sources';
import { productLabel, productOf } from '@/lib/dashboard/vendor';
import { RETENTION_MARKER, cleanUserName, formatEventType, type AuditEvent } from './events';
import { WithheldText } from './parts';

function SourceCell({ event }: { event: AuditEvent }) {
  if (isOpenAiSource(event._source)) return <>OpenAI Compliance API</>;
  if (event._source === 'otel') return <>OpenTelemetry</>;
  if (event._source === 'local-agent') return <>Agent</>;
  return <>{event.surface === 'cowork_partial' ? 'OpenTelemetry' : 'Anthropic Compliance API'}</>;
}

function StatusCell({ event }: { event: AuditEvent }) {
  if (!event.flagged) {
    return <span className="text-[#8F8F8F]"><Dot color="#D4D4D4">OK</Dot></span>;
  }
  if (isFullyDismissed(event.flag_reason)) {
    return (
      <span className="text-[#8F8F8F]" title="Pattern matched, but the confirmation check found it was not a genuine identifier">
        <Dot color="#D4D4D4">Dismissed</Dot>
      </span>
    );
  }
  const sev = flagSeverity(event.flag_reason);
  return (
    <span className="capitalize" style={{ color: SEVERITY_COLOR[sev] ?? SEVERITY_COLOR.low }}>
      <Dot color={SEVERITY_COLOR[sev] ?? SEVERITY_COLOR.low}>{sev}</Dot>
    </span>
  );
}

export default function EventsTable({ events, selectedEvent, handleEventClick, hasMore, loading, onLoadMore }: {
  events: AuditEvent[];
  selectedEvent: AuditEvent | null;
  handleEventClick: (event: AuditEvent) => void;
  hasMore: boolean;
  loading: boolean;
  onLoadMore: () => void;
}) {
  return (
    <>
      <span className="text-[13px] text-[#8F8F8F] tabular-nums -mb-2">
        {events.length} event{events.length !== 1 ? 's' : ''} shown{hasMore ? ', more available' : ''}
      </span>
      <Panel flush>
        <div className="overflow-x-auto">
          <table className={T.table}>
            <thead>
              <tr className={T.headRow}>
                <th scope="col" className={T.th}>Time</th>
                <th scope="col" className={T.th}>User</th>
                <th scope="col" className={`${T.th} hidden md:table-cell`}>Department</th>
                <th scope="col" className={T.th}>Product</th>
                <th scope="col" className={`${T.th} hidden md:table-cell`}>Source</th>
                <th scope="col" className={T.th}>Event</th>
                <th scope="col" className={`${T.th} hidden lg:table-cell`}>Preview</th>
                <th scope="col" className={T.thRight}>Status</th>
              </tr>
            </thead>
            <tbody>
              {events.map(event => {
                const selected = selectedEvent?.id === event.id;
                return (
                  <tr
                    key={event.id}
                    onClick={() => handleEventClick(event)}
                    className={`${T.row} cursor-pointer ${selected ? '!bg-[#F5F8FF]' : ''}`}
                  >
                    <td className={`${T.tdMute} whitespace-nowrap tabular-nums`}>
                      {new Date(event.occurred_at * 1000).toLocaleString('en-GB')}
                    </td>
                    <td className={`${T.td} whitespace-nowrap`}>
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); handleEventClick(event); }}
                        className="font-medium text-[#0A0A0A] hover:underline text-left"
                      >
                        {cleanUserName(event.user_id)}
                      </button>
                    </td>
                    <td className={`${T.tdMute} hidden md:table-cell`}>{event.department ?? 'No department'}</td>
                    <td className={`${T.td} whitespace-nowrap`}>
                      {/* An Office or Google prompt shows its app (Excel, Google Sheets...), not Cowork */}
                      <Tag>{event.product && event.product in PRODUCT_LABEL ? productFullName(event.product as WorkProduct) : productLabel(productOf(event.surface, event._source))}</Tag>
                      {event.surface === 'cowork_partial' && (
                        <span className="ml-1 text-[13px] text-[#8F8F8F]">Metadata only</span>
                      )}
                    </td>
                    <td className={`${T.td} hidden md:table-cell text-[13px] text-[#1F6F8B] whitespace-nowrap`}>
                      <SourceCell event={event} />
                    </td>
                    <td className={`${T.td} whitespace-nowrap`}>{formatEventType(event.event_type)}</td>
                    <td className={`${T.tdMute} hidden lg:table-cell max-w-[280px] truncate`}>
                      {event.text_withheld ? <WithheldText /> : event.content_preview === RETENTION_MARKER ? (
                        <span className="text-[#8F8F8F]">Content removed under the retention policy</span>
                      ) : (
                        event.content_preview || 'none'
                      )}
                    </td>
                    <td className={`${T.tdRight} whitespace-nowrap`}>
                      <StatusCell event={event} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {hasMore && (
          <PanelFoot>
            <div className="flex justify-center">
              <button
                type="button"
                onClick={onLoadMore}
                disabled={loading}
                className={B.secondary}
              >
                {loading ? 'Loading...' : 'Load more'}
              </button>
            </div>
          </PanelFoot>
        )}
      </Panel>
    </>
  );
}
