// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Spend by cost centre, with the people in each. The page owns which rows are open, so they stay
// open when the month changes.
import { Fragment, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Panel, T, B, Bar, cx } from '@/components/precision/ui';
import { peopleIn, UNMATCHED_LABEL, UNMATCHED_USER_ID } from '@/lib/finance/unmatched';
import { compactTokens, splitTokens } from '@/lib/ui/tokens';
import { fmtUsd, hasTokens, tokensBreakdown } from './helpers';
import type { ChargebackReport, ChargebackUser } from './types';

/** Cost centre rows shown before "Show all". */
const CENTRE_ROWS_SHOWN = 3;

/** The people inside one cost centre, as a nested flush table under its row. */
function UserTable({ users, openai, openaiOnly, missing }: { users: ChargebackUser[]; openai: boolean; openaiOnly: boolean; missing: ChargebackReport['missing'] }) {
  const usd = (u: ChargebackUser, p: NonNullable<ChargebackReport['missing']>[number], n: number) => (missing?.includes(p) ? 'not read' : u.unpricedOnly ? '-' : fmtUsd(n));
  const claude = !openai || !openaiOnly;
  const cell = 'px-2 py-2 text-right text-[#666666] tabular-nums';
  return (
    <table className={cx(T.table, 'text-[13px]')}>
      <thead>
        <tr className={cx(T.headRow, 'bg-[#FAFAFA]')}>
          <th scope="col" className={cx(T.th, '!pl-10')}>Person</th>
          {claude && <th scope="col" className={T.thRight}>{openai ? 'Claude Code tokens' : 'Tokens'}</th>}
          {claude && <th scope="col" className={T.thRight}>Cached</th>}
          {claude && <th scope="col" className={T.thRight}>{openai ? 'Claude Code' : 'Code'}</th>}
          {claude && <th scope="col" className={T.thRight}>{openai ? 'Claude Cowork' : 'Cowork'}</th>}
          {openai && <th scope="col" className={T.thRight}>ChatGPT</th>}
          {openai && <th scope="col" className={T.thRight}>Codex</th>}
          <th scope="col" className={T.thRight}>Total</th>
        </tr>
      </thead>
      <tbody>
        {users.map(u => (
          <tr key={u.userId} className="border-t border-[#F2F2F2]">
            <td className="px-2 py-2 pl-10 text-[#0A0A0A]">{u.userId === UNMATCHED_USER_ID ? UNMATCHED_LABEL : u.displayName}</td>
            {claude && (
              <td
                className="px-2 py-2 text-right text-[#8F8F8F] tabular-nums"
                title={u.tokens ? tokensBreakdown(u.tokens) : undefined}
              >
                {u.tokens && hasTokens(u.tokens) ? compactTokens(splitTokens(u.tokens).tokens) : 'not measured'}
              </td>
            )}
            {claude && (
              <td className="px-2 py-2 text-right text-[#8F8F8F] tabular-nums">
                {u.tokens && hasTokens(u.tokens) ? compactTokens(splitTokens(u.tokens).cached) : 'not measured'}
              </td>
            )}
            {claude && <td className={cell}>{usd(u, 'code', u.codeUsd)}</td>}
            {claude && <td className={cell}>{usd(u, 'cowork', u.coworkUsd)}</td>}
            {openai && <td className={cell}>{usd(u, 'chatgpt', u.chatgptUsd ?? 0)}</td>}
            {openai && <td className={cell}>{usd(u, 'codex', u.codexUsd ?? 0)}</td>}
            <td className="px-2 py-2 pr-4 text-right font-medium text-[#0A0A0A] tabular-nums">{u.unpricedOnly ? 'Not priced' : fmtUsd(u.totalUsd)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CentreRow({
  name,
  code,
  totalUsd,
  users,
  grandTotalUsd,
  unallocated = false,
  open,
  onToggle,
  openai,
  openaiOnly,
  missing,
}: {
  name: string;
  code?: string | null;
  totalUsd: number;
  users: ChargebackUser[];
  grandTotalUsd: number;
  unallocated?: boolean;
  open: boolean;
  onToggle: () => void;
  openai: boolean;
  openaiOnly: boolean;
  missing: ChargebackReport['missing'];
}) {
  const share = grandTotalUsd > 0 ? totalUsd / grandTotalUsd : 0;
  return (
    <Fragment>
      <tr className={cx(T.row, 'cursor-pointer')} onClick={onToggle}>
        <td className={T.td}>
          <button
            type="button"
            aria-expanded={open}
            onClick={e => { e.stopPropagation(); onToggle(); }}
            className={cx('inline-flex items-center gap-1.5 text-left font-medium hover:underline', unallocated ? 'text-[#B54708]' : 'text-[#0A0A0A]')}
          >
            <span className="text-[#B3B3B3] inline-block w-3 font-normal" aria-hidden="true">{open ? '▾' : '▸'}</span>
            {name}
          </button>
          {code && <span className="ml-2 font-mono text-[12px] text-[#8F8F8F]" title="GL code">{code}</span>}
        </td>
        <td className={cx(T.tdRight, 'text-[#666666]')}>{peopleIn(users)}</td>
        <td className={cx(T.td, 'w-[30%]')}>
          <div className="flex items-center gap-2">
            <div className="flex-1"><Bar pct={share * 100} tone={unallocated ? 'warn' : 'measured'} height={6} /></div>
            <span className="text-[13px] text-[#8F8F8F] tabular-nums w-9 text-right">{Math.round(share * 100)}%</span>
          </div>
        </td>
        <td className={cx(T.tdRight, 'font-medium')}>{fmtUsd(totalUsd)}</td>
      </tr>
      {open && (
        <tr className="border-t border-[#F2F2F2]">
          <td colSpan={4} className="p-0">
            <div className="overflow-x-auto"><UserTable users={users} openai={openai} openaiOnly={openaiOnly} missing={missing} /></div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export default function CostCentrePanel({
  report, centreKeys, openCentres, setOpenCentres, allCentreRows, setAllCentreRows, openai, openaiOnly,
  exportButton, closeButton,
}: {
  report: ChargebackReport;
  centreKeys: string[];
  openCentres: Set<string>;
  setOpenCentres: Dispatch<SetStateAction<Set<string>>>;
  allCentreRows: boolean;
  setAllCentreRows: Dispatch<SetStateAction<boolean>>;
  openai: boolean;
  openaiOnly: boolean;
  exportButton: ReactNode;
  closeButton: ReactNode;
}) {
  const toggleCentre = (key: string) => setOpenCentres(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const allOpen = centreKeys.length > 0 && centreKeys.every(k => openCentres.has(k));
  const centreCount = report.costCentres.length;
  // Top rows first (the report sorts centres by spend); Unallocated always shows, last.
  const shownCentres = allCentreRows ? report.costCentres : report.costCentres.slice(0, CENTRE_ROWS_SHOWN);

  return (
    <Panel
      title="By cost centre"
      subtitle={`${centreCount} centre${centreCount === 1 ? '' : 's'}${report.unallocated.users.length > 0 ? ', plus unallocated' : ''}`}
      right={
        <>
          <button
            type="button"
            className={B.link}
            onClick={() => setOpenCentres(allOpen ? new Set() : new Set(centreKeys))}
          >
            {allOpen ? 'Hide people' : 'Show people'}
          </button>
          {exportButton}
          {closeButton}
        </>
      }
      flush
    >
      <div className="overflow-x-auto">
        <table className={T.table}>
          <thead>
            <tr className={T.headRow}>
              <th scope="col" className={T.th}>Cost centre</th>
              <th scope="col" className={T.thRight}>People</th>
              <th scope="col" className={T.th}>Share</th>
              <th scope="col" className={T.thRight}>Spend</th>
            </tr>
          </thead>
          <tbody>
            {shownCentres.map(centre => (
              <CentreRow
                key={centre.name}
                name={centre.name}
                code={centre.code}
                totalUsd={centre.totalUsd}
                users={centre.users}
                grandTotalUsd={report.grandTotalUsd}
                open={openCentres.has(`centre:${centre.name}`)}
                onToggle={() => toggleCentre(`centre:${centre.name}`)}
                openai={openai}
                openaiOnly={openaiOnly}
                missing={report.missing}
              />
            ))}
            {report.unallocated.users.length > 0 && (
              <CentreRow
                name="Unallocated"
                totalUsd={report.unallocated.totalUsd}
                users={report.unallocated.users}
                grandTotalUsd={report.grandTotalUsd}
                unallocated
                open={openCentres.has('unallocated')}
                onToggle={() => toggleCentre('unallocated')}
                openai={openai}
                openaiOnly={openaiOnly}
                missing={report.missing}
              />
            )}
          </tbody>
        </table>
      </div>
      {report.costCentres.length > CENTRE_ROWS_SHOWN && (
        <div className="px-4 py-2.5 border-t border-[#F2F2F2]">
          <button
            type="button"
            className={B.link}
            aria-expanded={allCentreRows}
            onClick={() => setAllCentreRows(v => !v)}
          >
            {allCentreRows ? `Show the top ${CENTRE_ROWS_SHOWN} only` : `Show all ${centreKeys.length} rows`}
          </button>
        </div>
      )}
    </Panel>
  );
}
