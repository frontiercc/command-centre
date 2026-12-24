// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The detail pane for an event with no conversation to show: a lone chat or code prompt, a skill,
// a connector, or anything else.
import { Notice, Tag } from '@/components/precision/ui';
import { shownContent } from '@/lib/retention/marker';
import { formatEventType, timeOf, type AuditEvent } from './events';
import { Bubble, FlaggedMark, NoteBox, SectionHead, WithheldText } from './parts';

export function ChatPromptPanel({ selectedEvent }: { selectedEvent: AuditEvent }) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHead title="Chat prompt" />
      <Bubble
        kind="user"
        header={<>User · <span className="tabular-nums">{timeOf(selectedEvent.occurred_at)}</span>{selectedEvent.flagged ? <FlaggedMark /> : null}</>}
      >
        <div className="text-[14px] leading-[1.5] text-[#0A0A0A] whitespace-pre-wrap break-words">
          {selectedEvent.text_withheld ? <WithheldText /> : shownContent(selectedEvent.content_preview) || 'No content captured'}
        </div>
      </Bubble>

      {selectedEvent.flagged && selectedEvent.flag_reason ? (
        <Notice tone="error">
          <div className="flex flex-col gap-1">
            <span className="text-[13px] font-semibold">Flag detail</span>
            <span>{selectedEvent.flag_reason}</span>
          </div>
        </Notice>
      ) : null}

      {selectedEvent.metadata && (() => {
        try {
          const meta = JSON.parse(selectedEvent.metadata!);
          return (
            <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
              {meta.conversation_id && (
                <>
                  <dt className="text-[#8F8F8F]">Conversation</dt>
                  <dd className="m-0 font-mono text-[12px] text-[#4D4D4D]">{meta.conversation_id.slice(0, 12)}...</dd>
                </>
              )}
              {meta.prompt_length && (
                <>
                  <dt className="text-[#8F8F8F]">Prompt length</dt>
                  <dd className="m-0 tabular-nums">{meta.prompt_length} chars</dd>
                </>
              )}
            </dl>
          );
        } catch { return null; }
      })()}

      <NoteBox>
        <span className="font-semibold text-[#333333]">Source:</span> Claude Desktop. Prompts, and at most the first 50 words of a reply where one was sent.
      </NoteBox>
    </div>
  );
}

export function CodeEventPanel({ selectedEvent }: { selectedEvent: AuditEvent }) {
  return (
    <div className="flex flex-col gap-3">
      <SectionHead title={selectedEvent.event_type === 'code_user_message' ? 'Code prompt' : 'Code event'} />
      <Bubble
        kind={selectedEvent.event_type === 'code_user_message' ? 'user' : 'tool'}
        header={<>{formatEventType(selectedEvent.event_type)} ·<span className="tabular-nums">{timeOf(selectedEvent.occurred_at)}</span>{selectedEvent.flagged ? <FlaggedMark /> : null}</>}
      >
        <div className="text-[14px] leading-[1.5] text-[#0A0A0A] whitespace-pre-wrap break-words">
          {selectedEvent.text_withheld ? <WithheldText /> : shownContent(selectedEvent.content_preview) || 'No content captured'}
        </div>
      </Bubble>

      {selectedEvent.metadata && (() => {
        try {
          const meta = JSON.parse(selectedEvent.metadata!);
          return (
            <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
              {meta.session_id && (
                <>
                  <dt className="text-[#8F8F8F]">Session</dt>
                  <dd className="m-0 font-mono text-[12px] text-[#4D4D4D]">{meta.session_id.slice(0, 12)}...</dd>
                </>
              )}
              {meta.role && (
                <>
                  <dt className="text-[#8F8F8F]">Role</dt>
                  <dd className="m-0">{meta.role}</dd>
                </>
              )}
            </dl>
          );
        } catch { return null; }
      })()}

      <NoteBox>
        <span className="font-semibold text-[#333333]">Source:</span> {selectedEvent?._source === 'codex'
          ? "Codex log from OpenAI's Compliance API. Prompts, tool activity and at most the first 50 words of each reply."
          : 'Claude Code telemetry. Prompts, tool activity and at most the first 50 words of each reply.'}
      </NoteBox>
    </div>
  );
}

export function SkillPanel({ selectedEvent }: { selectedEvent: AuditEvent }) {
  let meta: { skill_name?: string; invocation_type?: string; session_id?: string } = {};
  try { meta = selectedEvent.metadata ? JSON.parse(selectedEvent.metadata) : {}; } catch { /* ignore */ }
  return (
    <div className="border border-[#EAEAEA] rounded-[10px] px-3 py-2.5 flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold text-[#0A0A0A]">Skill invoked</span>
      <span className="font-mono text-[14px] text-[#0A0A0A] break-all">{meta.skill_name || selectedEvent.content_preview || 'not recorded'}</span>
      {meta.invocation_type && (
        <span>
          <Tag tone={meta.invocation_type === 'agent_chained' ? 'neutral' : 'measured'}>
            {meta.invocation_type === 'agent_chained' ? 'Agent chained' : 'User typed'}
          </Tag>
        </span>
      )}
    </div>
  );
}

export function ConnectorPanel({ selectedEvent }: { selectedEvent: AuditEvent }) {
  let meta: { mcp_server?: string; mcp_tool?: string; success?: boolean; session_id?: string } = {};
  try { meta = selectedEvent.metadata ? JSON.parse(selectedEvent.metadata) : {}; } catch { /* ignore */ }
  return (
    <div className="border border-[#EAEAEA] rounded-[10px] px-3 py-2.5 flex flex-col gap-1.5">
      <span className="text-[13px] font-semibold text-[#0A0A0A]">Connector used</span>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-mono text-[14px] text-[#0A0A0A]">{meta.mcp_server || 'not recorded'}</span>
        {meta.mcp_tool && (
          <>
            <span className="text-[#B3B3B3]" aria-hidden="true">→</span>
            <span className="font-mono text-[14px] text-[#333333]">{meta.mcp_tool}</span>
          </>
        )}
        {meta.success !== undefined && (
          <Tag tone={meta.success ? 'neutral' : 'bad'}>
            {meta.success ? 'Success' : 'Failed'}
          </Tag>
        )}
      </div>
    </div>
  );
}

export function StandardEventPanel({ selectedEvent }: { selectedEvent: AuditEvent }) {
  return (
    <div className="flex flex-col gap-3">
      {selectedEvent.content_preview && (
        <div className="flex flex-col gap-1">
          <SectionHead title="Content preview" />
          <div className="border border-[#EAEAEA] bg-[#FAFAFA] rounded-[10px] p-3 text-[14px] text-[#333333] whitespace-pre-wrap break-words">
            {shownContent(selectedEvent.content_preview)}
          </div>
        </div>
      )}
      {selectedEvent.metadata && (
        <div className="flex flex-col gap-1">
          <SectionHead title="Metadata" />
          <pre className="m-0 border border-[#EAEAEA] bg-[#FAFAFA] rounded-[10px] p-3 text-[13px] text-[#4D4D4D] font-mono whitespace-pre-wrap break-all">
            {(() => { try { return JSON.stringify(JSON.parse(selectedEvent.metadata!), null, 2); } catch { return selectedEvent.metadata; } })()}
          </pre>
        </div>
      )}
    </div>
  );
}
