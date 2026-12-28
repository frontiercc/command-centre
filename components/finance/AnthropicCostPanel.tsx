// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

/**
 * Anthropic's own cost figures for the month (lib/finance/enterprise-cost.ts):
 * by product, with Chat and Cowork unified and Claude in Office and Google as
 * rows of their own, and by person. Shown as Anthropic reports them, beside
 * Command Centre's figures and never added to them. Needs the Analytics API
 * key (or the Admin API key); demo figures carry a Demo data tag.
 */
import { useState } from 'react';
import { Panel, T, Tag, Muted, B, LOAD_FAILED } from '@/components/precision/ui';

export interface AnthropicCostData {
  source: 'live' | 'mock' | 'none';
  byProduct: Array<{ product: string; usd: number }>;
  byPerson: Array<{ userId: string; email: string | null; name: string | null; deleted: boolean; usd: number; byProduct: Array<{ product: string; usd: number }> }>;
  /** Someone excluded from monitoring has cost this month and is not in byPerson. */
  peopleLeftOut?: boolean;
}

/** Anthropic's product values, in plain names. An unknown value is shown as sent. */
const PRODUCT_NAMES: Record<string, string> = {
  chat: 'Claude Chat',
  cowork: 'Claude Cowork',
  claude_code: 'Claude Code',
  chat_cowork_unified: 'Chat and Cowork',
  office_agent: 'Claude in Office and Google',
  claude_in_chrome: 'Claude in Chrome',
  claude_design: 'Claude Design',
  claude_tag: 'Claude Tag',
  claude_meetings: 'Claude Meetings',
  science: 'Claude Science',
  cc_security_autopatch: 'Claude Security',
  other: 'Other',
};
export const productName = (p: string) => PRODUCT_NAMES[p] ?? p.replace(/_/g, ' ');

const fmtUsd = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const PEOPLE_SHOWN = 10;

export default function AnthropicCostPanel({ data, month, alone = false }: {
  data: AnthropicCostData | null | undefined;
  /** The past month shown ("October 2026"); absent for this month. */
  month?: string;
  /** Shown with no totals above it. */
  alone?: boolean;
}) {
  const [allPeople, setAllPeople] = useState(false);
  const title = 'Anthropic\u2019s reported cost';
  const subtitle = `${month ?? 'This month'}${alone ? '' : ', not included in the totals above'}`;

  if (!data) return <Panel title={title} subtitle={subtitle}><Muted>{LOAD_FAILED}</Muted></Panel>;
  if (data.source === 'none') {
    return (
      <Panel title={title} subtitle={subtitle}>
        <Muted>Add an Analytics API key under Admin → Access &amp; Keys to see Anthropic’s figures.</Muted>
      </Panel>
    );
  }
  const demo = data.source === 'mock' ? <Tag tone="warn">Demo data</Tag> : undefined;
  const leftOut = data.peopleLeftOut
    ? <p className="m-0 px-4 py-2.5 border-t border-[#F2F2F2] text-[13px] text-[#8F8F8F]">People excluded from monitoring are not listed; the totals include them.</p> : null;
  if (data.byProduct.length === 0) {
    return <Panel title={title} badge={demo} subtitle={subtitle}><Muted>Anthropic reports no cost for {month ?? 'this month yet'}.</Muted></Panel>;
  }

  const total = data.byProduct.reduce((n, p) => n + p.usd, 0);
  const people = allPeople ? data.byPerson : data.byPerson.slice(0, PEOPLE_SHOWN);

  return (
    <div className="flex flex-col gap-4">
      <Panel title={title} badge={demo} subtitle={subtitle} flush>
        <div className="overflow-x-auto">
          <table className={`${T.table} min-w-[360px]`}>
            <thead>
              <tr className={T.headRow}>
                <th scope="col" className={T.th}>Product</th>
                <th scope="col" className={T.thRight}>Cost</th>
                <th scope="col" className={T.thRight}>Share</th>
              </tr>
            </thead>
            <tbody>
              {data.byProduct.map(p => (
                <tr key={p.product} className={T.row}>
                  <td className={T.td}>{productName(p.product)}</td>
                  <td className={T.tdRight}>{fmtUsd(p.usd)}</td>
                  <td className={T.tdRight}>{total > 0 ? `${Math.round((p.usd / total) * 100)}%` : '–'}</td>
                </tr>
              ))}
              <tr className={T.row}>
                <td className={`${T.td} font-semibold`}>Total</td>
                <td className={`${T.tdRight} font-semibold`}>{fmtUsd(total)}</td>
                <td className={T.tdRight} />
              </tr>
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="By person" badge={demo} subtitle={subtitle} flush>
        {data.byPerson.length === 0 && data.peopleLeftOut ? null : data.byPerson.length === 0 ? (
          <div className="p-3"><Muted>Anthropic reports no cost by person for {month ?? 'this month'}.</Muted></div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className={`${T.table} min-w-[520px]`}>
                <thead>
                  <tr className={T.headRow}>
                    <th scope="col" className={T.th}>Person</th>
                    <th scope="col" className={T.thRight}>Cost</th>
                    <th scope="col" className={T.th}>Products</th>
                  </tr>
                </thead>
                <tbody>
                  {people.map(p => (
                    <tr key={p.userId} className={T.row}>
                      <td className={T.td}>
                        {p.name || p.email || 'Unknown'}
                        {p.name && p.email && <span className="block text-[12px] text-[#8F8F8F]">{p.email}</span>}
                        {p.deleted && <span className="block text-[12px] text-[#8F8F8F]">No longer a member</span>}
                      </td>
                      <td className={T.tdRight}>{fmtUsd(p.usd)}</td>
                      <td className={T.tdMute}>{p.byProduct.map(b => `${productName(b.product)} ${fmtUsd(b.usd)}`).join(' · ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.byPerson.length > PEOPLE_SHOWN && (
              <div className="px-4 py-2.5 border-t border-[#F2F2F2]">
                <button type="button" className={B.link} aria-expanded={allPeople} onClick={() => setAllPeople(v => !v)}>
                  {allPeople ? `Show the top ${PEOPLE_SHOWN} only` : `Show all ${data.byPerson.length} people`}
                </button>
              </div>
            )}
          </>
        )}
        {leftOut}
      </Panel>
    </div>
  );
}
