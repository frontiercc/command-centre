// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The conversation in the detail pane: one thread for Cowork, Code, ChatGPT and Codex sessions,
// one for Claude Chat.
import { Fragment } from 'react';
import { Tag } from '@/components/precision/ui';
import { shownContent } from '@/lib/retention/marker';
import { RETENTION_MARKER, timeOf, type ChatThreadMessage, type CoworkMessage } from './events';
import { Bubble, FlagLine, FlaggedMark, MetaRow, WithheldText } from './parts';

/** The opening of the AI's reply under the prompt it answers: at most the first 50 words are kept. */
function ReplyOpening({ msg, by }: { msg: CoworkMessage; by: string }) {
  if (!msg.reply_opening) return null;
  const words = msg.reply_words != null ? Number(msg.reply_words) : null;
  const facts = [
    words != null ? `${words.toLocaleString('en-GB')} word${words === 1 ? '' : 's'} in full` : null,
    Number(msg.reply_has_code) === 1 ? 'includes code' : null,
    msg.reply_model,
  ].filter(Boolean).join(' · ');
  return (
    <Bubble kind="assistant" header={<>{by} · first 50 words</>}>
      <div className="text-[14px] leading-[1.5] text-[#333333] whitespace-pre-wrap break-words">
        {msg.reply_opening}{words != null && words > 50 ? ' …' : ''}
      </div>
      {facts && <span className="text-[12px] text-[#8F8F8F]">{facts}</span>}
    </Bubble>
  );
}

/** Icon per synced resource. */
function resourceIcon(mimeType: string | null): string {
  if (mimeType?.includes('presentation') || mimeType?.includes('spreadsheet')) return '📊';
  if (mimeType?.includes('document')) return '📄';
  if (mimeType?.includes('folder')) return '📁';
  return '📎';
}

function resourceKind(mimeType: string | null): string {
  if (mimeType?.includes('presentation')) return 'Slides';
  if (mimeType?.includes('spreadsheet')) return 'Sheet';
  if (mimeType?.includes('document')) return 'Doc';
  if (mimeType?.includes('folder')) return 'Folder';
  return 'File';
}

export function ChatThread({ messages }: { messages: ChatThreadMessage[] }) {
  if (messages.length === 0) {
    return (
      <p className="m-0 text-[13px] text-[#8F8F8F] py-4">No messages in this conversation.</p>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      {messages.map((msg) => {
        if (msg.role === 'assistant') {
          // Metadata marker only — assistant text is never stored or shown.
          const parts = ['Claude replied'];
          if (msg.model) parts.push(msg.model);
          if (msg.artifacts_count) parts.push(`${msg.artifacts_count} artifact${msg.artifacts_count !== 1 ? 's' : ''}`);
          if (msg.generated_files_count) parts.push(`${msg.generated_files_count} file${msg.generated_files_count !== 1 ? 's' : ''}`);
          return (
            <MetaRow key={msg.id} time={msg.occurred_at} icon="↩">{parts.join(' · ')}</MetaRow>
          );
        }

        return (
          <Bubble
            key={msg.id}
            kind="user"
            header={<>User · <span className="tabular-nums">{timeOf(msg.occurred_at)}</span>{msg.flagged ? <FlaggedMark /> : null}</>}
          >
            <div className="text-[14px] leading-[1.5] text-[#0A0A0A] whitespace-pre-wrap break-words">
              {msg.text_withheld ? <WithheldText /> : msg.content === RETENTION_MARKER ? (
                <span className="text-[13px] text-[#8F8F8F]">Content removed under the retention policy</span>
              ) : (
                msg.content || <span className="text-[#8F8F8F]">No content captured</span>
              )}
            </div>
            {msg.flagged && msg.flag_reason ? <FlagLine reason={msg.flag_reason} /> : null}
          </Bubble>
        );
      })}
    </div>
  );
}

/** A session's messages, newest first; turns are numbered in time order, so the top one is the latest. */
export function CoworkThread({ messages, by }: { messages: CoworkMessage[]; by: string }) {
  if (messages.length === 0) {
    return (
      <p className="m-0 text-[13px] text-[#8F8F8F] py-4">No messages in this session.</p>
    );
  }

  const turns: { promptId: string | null; messages: CoworkMessage[] }[] = [];
  for (const msg of messages) {
    const last = turns[turns.length - 1];
    if (last && last.promptId === msg.prompt_id) {
      last.messages.push(msg);
    } else {
      turns.push({ promptId: msg.prompt_id, messages: [msg] });
    }
  }
  const multiTurn = turns.length > 1;

  return (
    <div className="flex flex-col gap-4">
      {turns.map((turn, ti) => (
        <div key={turn.promptId ?? ti} className="flex flex-col gap-2.5">
          {multiTurn && (
            <div className="flex items-center gap-2">
              <div className="h-px flex-1 bg-[#EAEAEA]" />
              <span className="text-[12px] text-[#8F8F8F] whitespace-nowrap tabular-nums">
                Turn {turns.length - ti} · {timeOf(Math.min(...turn.messages.map(m => m.occurred_at)))}
              </span>
              <div className="h-px flex-1 bg-[#EAEAEA]" />
            </div>
          )}
          {turn.messages.map((msg) => {
            const isUser = msg.role === 'human' || msg.role === 'user' || msg.message_type === 'cowork_user_message' || msg.message_type === 'code_user_message';
            const isAssistant = msg.role === 'assistant' || msg.message_type === 'cowork_assistant_message';
            const isTool = msg.message_type === 'cowork_tool_result';
            const isGitDiff = msg.message_type === 'cowork_git_diff';
            const isToolActivity = msg.message_type === 'cowork_tool_metadata';

            // Render tool activity rows compactly — they're metadata, not content
            if (isToolActivity) {
              return (
                <MetaRow key={msg.id} time={msg.occurred_at} icon="⚙">
                  <span className="font-mono">{shownContent(msg.content_preview) || 'Tool activity'}</span>
                </MetaRow>
              );
            }

            const label = isUser ? 'User' : isAssistant ? 'Claude' : isTool ? `Tool: ${msg.tool_name || 'unknown'}` : isGitDiff ? 'Git diff' : msg.message_type;

            return (
              <Fragment key={msg.id}>
              <Bubble
                kind={isUser ? 'user' : isAssistant ? 'assistant' : 'tool'}
                header={<>{label} · <span className="tabular-nums">{timeOf(msg.occurred_at)}</span>{msg.flagged ? <FlaggedMark /> : null}</>}
              >
                {/* Content — show preview with expandable full text for long messages */}
                <div className={`text-[14px] leading-[1.5] whitespace-pre-wrap break-words ${isUser ? 'text-[#0A0A0A]' : 'text-[#333333]'}`}>
                  {msg.text_withheld ? <WithheldText /> : msg.content_preview === RETENTION_MARKER ? (
                    <span className="text-[13px] text-[#8F8F8F]">Content removed under the retention policy</span>
                  ) : msg.content_full && msg.content_full.length > 300 ? (
                    <details>
                      <summary className="cursor-pointer">{msg.content_preview || msg.content_full.slice(0, 200)}…</summary>
                      <div className="mt-1">{msg.content_full}</div>
                    </details>
                  ) : (
                    msg.content_full || msg.content_preview || (
                      <span className="text-[#8F8F8F]">No content captured</span>
                    )
                  )}
                </div>

                {/* Tool details */}
                {isTool && msg.tool_input_preview && (
                  <details className="mt-1">
                    <summary className="text-[13px] text-[#1F6F8B] cursor-pointer">Input</summary>
                    <pre className="m-0 mt-1 text-[12px] font-mono text-[#4D4D4D] bg-white border border-[#EAEAEA] rounded-[6px] p-2 overflow-x-auto">{msg.tool_input_preview}</pre>
                  </details>
                )}
                {isTool && msg.tool_output_preview && (
                  <details>
                    <summary className="text-[13px] text-[#1F6F8B] cursor-pointer">Output</summary>
                    <pre className="m-0 mt-1 text-[12px] font-mono text-[#4D4D4D] bg-white border border-[#EAEAEA] rounded-[6px] p-2 overflow-x-auto">{msg.tool_output_preview}</pre>
                  </details>
                )}

                {/* Synced MCP resources (Google Drive docs, etc.) */}
                {isUser && msg.synced_resources && (() => {
                  let resources: Array<{ name: string; uri: string | null; mimeType: string | null }> = [];
                  try { resources = JSON.parse(msg.synced_resources); } catch { return null; }
                  if (!resources.length) return null;
                  return (
                    <div className="mt-1.5 pt-1.5 border-t border-[#C9DEE6] flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] text-[#666666] shrink-0"><span aria-hidden="true">📎</span> Synced:</span>
                      {resources.map((r, i) => {
                        const chip = (
                          <span className="inline-flex items-center gap-1.5 bg-white border border-[#EAEAEA] text-[13px] text-[#333333] px-1.5 py-px rounded-[6px] max-w-xs truncate">
                            <span aria-hidden="true">{resourceIcon(r.mimeType)}</span><Tag>{resourceKind(r.mimeType)}</Tag>{r.name}
                          </span>
                        );
                        return r.uri ? (
                          <a key={i} href={r.uri} target="_blank" rel="noopener noreferrer" className="hover:opacity-75">{chip}</a>
                        ) : <span key={i}>{chip}</span>;
                      })}
                    </div>
                  );
                })()}

                {/* Flag reason */}
                {msg.flagged && msg.flag_reason ? <FlagLine reason={msg.flag_reason} /> : null}

                {/* Token usage */}
                {msg.token_usage && (
                  <div className="text-[12px] text-[#8F8F8F]">
                    Tokens: {msg.token_usage}
                  </div>
                )}
              </Bubble>
              {isUser && <ReplyOpening msg={msg} by={by} />}
              </Fragment>
            );
          })}
        </div>
      ))}
    </div>
  );
}
