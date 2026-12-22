// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The detail pane's Session stats box: cost, tokens, tools and files, and where the money went.
import type { ReactNode } from 'react';
import WhereMoneyWent, { SplitLine, spendMoney } from '@/components/finance/WhereMoneyWent';
import { formatDuration } from '@/components/pulse/code/CodeStatStrip';
import { hasBreakdown, onlyModel } from '@/lib/finance/where-money-went';
import { isOpenAiSource } from '@/lib/openai/sources';
import { tokensText } from '@/lib/ui/tokens';
import type { AuditEvent, SessionEnrichment, SessionSpend } from './events';
import { Mono } from './parts';

export default function SessionStats({ selectedEvent, sessionSpend, isCodeEvent }: {
  selectedEvent: AuditEvent;
  sessionSpend: SessionSpend | null;
  isCodeEvent: boolean;
}) {
  if (!selectedEvent.session_enrichment) return null;
  let en: SessionEnrichment;
  try { en = JSON.parse(selectedEvent.session_enrichment); } catch { return null; }
  const files: string[] = (() => { try { return en.files_uploaded ? JSON.parse(en.files_uploaded) : []; } catch { return []; } })();
  const tools: string[] = (() => { try { return en.unique_tools ? JSON.parse(en.unique_tools) : []; } catch { return []; } })();
  const models: string[] = (() => { try { return en.models_used ? JSON.parse(en.models_used) : []; } catch { return []; } })();
  const totalTokens = (en.input_tokens || 0) + (en.output_tokens || 0);
  const facts: ReactNode[] = [];
  const liveCost = sessionSpend?.conversation.totalUsd ?? null;
  const cost = liveCost ?? en.cost_usd;
  const costIsEstimate = selectedEvent?._source === 'chatgpt_chat' || selectedEvent?._source === 'chatgpt_work';
  if (cost != null) facts.push(<span key="cost" className="font-semibold text-[#0A0A0A]">{costIsEstimate ? 'Estimated cost' : 'Cost'}: ${cost.toFixed(4)}</span>);
  if (totalTokens > 0 || en.cached_tokens) facts.push(<span key="tok">{tokensText(totalTokens, en.cached_tokens ?? 0)}</span>);
  if (en.tool_call_count != null && en.tool_call_count > 0) facts.push(<span key="tools">{en.tool_call_count} tool call{en.tool_call_count !== 1 ? 's' : ''}</span>);
  if (en.duration_secs != null && en.duration_secs > 0) facts.push(<span key="dur">{formatDuration(en.duration_secs)} duration</span>);
  if (en.total_commits != null && en.total_commits > 0) facts.push(<span key="commits" className="text-[#1A7F37] font-medium">{en.total_commits} commit{en.total_commits !== 1 ? 's' : ''}</span>);
  if (en.total_errors != null && en.total_errors > 0) facts.push(<span key="err" className="text-[#B42318]">{en.total_errors} error{en.total_errors !== 1 ? 's' : ''}</span>);
  return (
    <div className="border border-[#EAEAEA] rounded-[10px] px-3 py-2.5 flex flex-col gap-1.5 text-[13px]">
      <span className="font-semibold text-[#1F6F8B]">
        {isCodeEvent || isOpenAiSource(selectedEvent?._source) ? 'Session stats' : 'Session stats (OTel)'}
      </span>
      {facts.length > 0 && (
        <span className="flex flex-wrap gap-x-1.5 text-[#333333] tabular-nums">
          {facts.map((f, i) => <span key={i}>{i > 0 && <span className="text-[#B3B3B3]">· </span>}{f}</span>)}
        </span>
      )}
      {models.length > 0 && (
        <span className="text-[#666666]">
          Model{models.length > 1 ? 's' : ''}: {models.join(', ')}
        </span>
      )}
      {en.git_branch && (
        <span className="text-[#666666]">
          Branch: <Mono>{en.git_branch}</Mono>
        </span>
      )}
      {en.cwd && (
        <span className="font-mono text-[12px] text-[#666666] truncate" title={en.cwd}>{en.cwd}</span>
      )}
      {tools.length > 0 && (
        <span className="text-[#666666]">Tools: {tools.join(', ')}</span>
      )}
      {files.length > 0 && (
        <span className="text-[#666666] flex flex-wrap items-center gap-1">
          Files uploaded:
          {files.map(f => <Mono key={f}>{f}</Mono>)}
        </span>
      )}
      {(selectedEvent?._source === 'chatgpt_chat' || selectedEvent?._source === 'chatgpt_work') && cost != null && (
        <span className="text-[#8F8F8F]">
          Cost is an estimate: OpenAI reports ChatGPT cost per hour, so each hour&apos;s cost is shared evenly across the replies in it. Priced at OpenAI&apos;s USD token rates.
        </span>
      )}
      {selectedEvent?._source === 'codex' && cost != null && (
        <span className="text-[#8F8F8F]">Priced from each turn&apos;s tokens at OpenAI&apos;s USD token rates.</span>
      )}
      {sessionSpend && (sessionSpend.prompt || hasBreakdown(sessionSpend.conversation) || sessionSpend.conversation.byModel.length > 1) && (
        <span className="flex flex-col gap-1.5 pt-1.5 mt-0.5 border-t border-[#F2F2F2]">
          <span className="font-semibold text-[#0A0A0A]">Where the money went</span>
          {sessionSpend.prompt && (
            <span className="flex flex-col gap-0.5">
              <span className="text-[#333333] tabular-nums">
                This prompt: {sessionSpend.prompt.totalUsd === null ? 'not priced' : spendMoney(sessionSpend.prompt.totalUsd)}
                <span className="text-[#8F8F8F]"> ({sessionSpend.prompt.calls} model call{sessionSpend.prompt.calls === 1 ? '' : 's'})</span>
              </span>
              <SplitLine s={sessionSpend.prompt} />
            </span>
          )}
          {/* ChatGPT and Codex conversations run on one model: name it in the line, not a one-line list. */}
          {isOpenAiSource(selectedEvent?._source) && onlyModel(sessionSpend.conversation) ? (
            <span className="text-[#333333] tabular-nums">
              This conversation: {sessionSpend.conversation.totalUsd === null ? 'not priced' : spendMoney(sessionSpend.conversation.totalUsd)}, all on{' '}
              <span className="font-mono text-[12px]">{onlyModel(sessionSpend.conversation)}</span>
            </span>
          ) : (
            <>
              <span className="text-[#333333]">This conversation</span>
              <WhereMoneyWent s={sessionSpend.conversation} showModels />
            </>
          )}
          {sessionSpend.conversation.unpricedModels.length > 0 && (
            <span className="text-[13px] text-[#B54708]">Not priced, so left out: {sessionSpend.conversation.unpricedModels.join(', ')}</span>
          )}
        </span>
      )}
    </div>
  );
}
