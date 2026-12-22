// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0
// Some icon drawings in this file are from Lucide (ISC); see THIRD-PARTY-NOTICES.md.

'use client';

// The pane that slides over the Audit Log when an event is chosen. The page loads what it shows.
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { Notice, Tag } from '@/components/precision/ui';
import { PRODUCT_LABEL, productFullName, type WorkProduct } from '@/lib/pulse/cowork/products';
import { isOpenAiSource, OPENAI_SOURCE_LABELS } from '@/lib/openai/sources';
import { productLabel, productOf } from '@/lib/dashboard/vendor';
import SessionStats from './SessionStats';
import { ChatPromptPanel, CodeEventPanel, ConnectorPanel, SkillPanel, StandardEventPanel } from './EventPanels';
import { ChatThread, CoworkThread } from './Threads';
import { answeredBy, formatEventType, type AuditEvent, type ChatThreadMessage, type CoworkMessage, type SessionSpend } from './events';
import { NoteBox, SectionHead } from './parts';

export default function EventDetail({
  selectedEvent, onClose, sessionSpend, coworkMessages, coworkLoading, chatThreadMessages, chatThreadLoading,
}: {
  selectedEvent: AuditEvent;
  onClose: () => void;
  sessionSpend: SessionSpend | null;
  coworkMessages: CoworkMessage[];
  coworkLoading: boolean;
  chatThreadMessages: ChatThreadMessage[];
  chatThreadLoading: boolean;
}) {
  const isSkillEvent = selectedEvent?.event_type === 'cowork_skill_event';
  const isMcpEvent = selectedEvent?.event_type === 'cowork_mcp_event';
  const isCoworkEvent = selectedEvent?.surface === 'cowork';
  const isCodeEvent = selectedEvent?.surface === 'code';
  const isChatEvent = selectedEvent?.surface === 'chat' && selectedEvent?.event_type === 'chat_prompt';
  let hasSessionId: string | null = selectedEvent?.session_id || null;
  if (!hasSessionId && selectedEvent?.metadata) {
    try { hasSessionId = JSON.parse(selectedEvent.metadata)?.session_id || null; } catch { /* ignore */ }
  }

  return (
    <div className="fixed inset-0 z-40 flex justify-end">
      <div className="fixed inset-0 bg-[#0A0A0A]/[0.18]" onClick={onClose} aria-hidden="true" />
      <aside
        aria-label="Event detail"
        className={`relative ${(isCoworkEvent || isCodeEvent || isChatEvent) && hasSessionId ? 'w-full sm:max-w-[600px]' : 'w-full sm:max-w-lg'} bg-white border-l border-[#EAEAEA] flex flex-col h-full`}
      >
        <div className="h-12 shrink-0 flex items-center gap-2.5 px-5 border-b border-[#EAEAEA]">
          <h2 className="m-0 text-[14px] font-semibold text-[#0A0A0A] truncate">
            {isOpenAiSource(selectedEvent?._source) ? `${OPENAI_SOURCE_LABELS[selectedEvent!._source as keyof typeof OPENAI_SOURCE_LABELS]} ${hasSessionId ? (selectedEvent!._source === 'codex' ? 'session' : 'conversation') : 'event'}` : isChatEvent ? (hasSessionId ? 'Chat conversation' : 'Chat prompt') : isCodeEvent ? (hasSessionId ? 'Code session' : 'Code event') : isSkillEvent ? 'Skill invocation' : isMcpEvent ? 'Connector usage' : isCoworkEvent ? 'Cowork session' : 'Event detail'}
          </h2>
          {selectedEvent.flagged ? <Tag tone="bad">Flagged</Tag> : null}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="ml-auto w-8 h-8 rounded-[10px] inline-flex items-center justify-center text-[#666666] hover:bg-[#F2F2F2] hover:text-[#0A0A0A]"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>

        <div className="px-5 py-4 flex flex-col gap-3.5 overflow-y-auto">
          {/* Event metadata */}
          <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] sm:grid-cols-[96px_minmax(0,1fr)_80px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
            <dt className="text-[#8F8F8F]">User</dt>
            <dd className="m-0 font-medium text-[#0A0A0A] break-all">{selectedEvent.user_id}</dd>
            <dt className="text-[#8F8F8F]">Product</dt>
            <dd className="m-0"><Tag>{selectedEvent.product && selectedEvent.product in PRODUCT_LABEL ? productFullName(selectedEvent.product as WorkProduct) : productLabel(productOf(selectedEvent.surface, selectedEvent._source))}</Tag></dd>
            <dt className="text-[#8F8F8F]">Time</dt>
            <dd className="m-0 tabular-nums">{new Date(selectedEvent.occurred_at * 1000).toLocaleString('en-GB')}</dd>
            <dt className="text-[#8F8F8F]">Event</dt>
            <dd className="m-0 break-all">{formatEventType(selectedEvent.event_type)}</dd>
            <dt className="text-[#8F8F8F]">Event ID</dt>
            <dd className="m-0 font-mono text-[12px] text-[#4D4D4D]">{selectedEvent.id.slice(0, 12)}...</dd>
          </dl>

          {selectedEvent.flagged ? (
            <Notice tone="error">
              <div className="flex flex-col gap-1">
                <span className="text-[13px] font-semibold">Flag reason</span>
                <span>{selectedEvent.flag_reason || 'Flagged by system'}</span>
                {selectedEvent.pii_verdict_reason ? (
                  <span className="text-[13px] text-[#8F4A40]">Why: {selectedEvent.pii_verdict_reason}</span>
                ) : null}
              </div>
            </Notice>
          ) : null}

          {/* OTel session enrichment — cost, tokens, tools, uploads */}
          <SessionStats selectedEvent={selectedEvent} sessionSpend={sessionSpend} isCodeEvent={isCodeEvent} />

          {/* Chat prompt detail — fallback single-event view when there's no
              conversation_id to thread (legacy rows without session_id) */}
          {isChatEvent && !hasSessionId ? (
            <ChatPromptPanel selectedEvent={selectedEvent} />
          ) : null}

          {/* Code event detail — single-event panel only when there's no session to thread */}
          {isCodeEvent && !hasSessionId ? (
            <CodeEventPanel selectedEvent={selectedEvent} />
          ) : null}

          {/* Skill invocation detail */}
          {isSkillEvent && <SkillPanel selectedEvent={selectedEvent} />}

          {/* MCP connector detail */}
          {isMcpEvent && <ConnectorPanel selectedEvent={selectedEvent} />}

          {/* Cowork / Code conversation thread */}
          {(isCoworkEvent || isCodeEvent) && hasSessionId ? (
            <div className="flex flex-col gap-2.5">
              <SectionHead
                title="Conversation"
                count={`${coworkMessages.length} message${coworkMessages.length !== 1 ? 's' : ''}`}
              />
              {coworkLoading ? (
                <LoadingSpinner />
              ) : (
                <CoworkThread messages={[...coworkMessages].reverse()} by={answeredBy(selectedEvent?._source)} />
              )}
            </div>
          ) : isChatEvent && hasSessionId ? (
            <div className="flex flex-col gap-2.5">
              <SectionHead
                title="Conversation"
                count={`${chatThreadMessages.length} message${chatThreadMessages.length !== 1 ? 's' : ''}`}
              />
              {chatThreadLoading ? (
                <LoadingSpinner />
              ) : (
                <>
                  <ChatThread messages={chatThreadMessages} />
                  <NoteBox>
                    <span className="font-semibold text-[#333333]">Source:</span> {selectedEvent._source === 'local-agent' ? 'Claude Desktop (Local Agent)' : 'Compliance API'}. Only user prompts are stored as text. Assistant turns show model + artifact/file counts only.
                  </NoteBox>
                </>
              )}
            </div>
          ) : isCoworkEvent ? (
            <NoteBox>
              This event does not have an associated session ID. Conversation content is unavailable.
            </NoteBox>
          ) : !isCodeEvent && !isChatEvent ? (
            /* Standard event detail for compliance/OTel events */
            <StandardEventPanel selectedEvent={selectedEvent} />
          ) : null}
        </div>
      </aside>
    </div>
  );
}
