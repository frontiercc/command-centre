// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Whether the month is closed or estimated, and why the figures differ from the invoices.
import { Pill, Tag } from '@/components/precision/ui';
import { includesEstimate } from '@/lib/finance/estimated';
import type { ChargebackReport } from './types';

export default function MonthStatus({ report, openai, openaiOnly, claudeShown }: {
  report: ChargebackReport;
  openai: boolean;
  openaiOnly: boolean;
  claudeShown: boolean;
}) {
  const estimated = includesEstimate(report);
  return (
    <div className="flex flex-col gap-1.5">
      {(report.status === 'closed' || estimated) && (
        <div className="flex items-center gap-2 flex-wrap">
          {report.status === 'closed' && <Pill>Closed</Pill>}
          {report.status === 'closed' && report.closedAt && (
            <span className="text-[13px] text-[#8F8F8F]">
              Closed on {new Date(report.closedAt * 1000).toLocaleDateString()}
            </span>
          )}
          {estimated && (
            <Tag tone="measured">
              {report.status === 'closed' ? 'Closed with estimated spend' : 'Includes estimated spend, for visibility, not billing'}
            </Tag>
          )}
        </div>
      )}
      <details className="text-[13px] text-[#8F8F8F]">
        <summary className="cursor-pointer select-none hover:text-[#4D4D4D] w-fit">
          {!openai ? 'Why this differs from your Anthropic invoice' : openaiOnly ? 'Why this differs from your OpenAI invoice' : 'Why this differs from your Anthropic and OpenAI invoices'}
        </summary>
        {claudeShown && (
          <p className="m-0 mt-1.5 leading-5 max-w-2xl">
            {openai ? 'Claude Code' : 'Code'} spend is an estimate: measured tokens at list price. Actual Anthropic, Bedrock, or
            Vertex billing may include volume discounts, credits, or different regional pricing. {openai ? 'Claude Cowork' : 'Cowork'} spend
            reflects the actual per-request API cost recorded at the time. Neither figure includes {openai ? '' : 'non-Claude usage, '}taxes or
            account-level adjustments.
          </p>
        )}
        {openai && (
          <p className="m-0 mt-1.5 leading-5 max-w-2xl">
            ChatGPT and Codex spend is priced from token usage at OpenAI&apos;s published USD rates for token-based
            Enterprise contracts. A credit-based contract, negotiated discounts, seat fees, taxes and account-level
            adjustments are not reflected. The ChatGPT licence is shown on its own line, never added to usage.
          </p>
        )}
      </details>
    </div>
  );
}
