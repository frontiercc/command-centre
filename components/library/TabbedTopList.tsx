// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Board's list of skills and connectors, ten to a page.
import { useState } from 'react';
import Link from 'next/link';
import { Bar, T, B, Muted, cx } from '@/components/precision/ui';
import { fmt, num, openaiOnBoard, readWriteLine, sinceLabel } from './board-helpers';
import { ICON, LineIcon, PanelTabs, ProductTags, VoteButton } from './board-parts';
import { InstallButton, InstallPanel } from './InstallGuide';
import type { LibraryEntry } from './board-types';

const TAB_PAGE_SIZE = 10;

export default function TabbedTopList({
  skills,
  connectors,
  skillTotal,
  connectorTotal,
  connectorAnthropic,
  since,
  onVote,
}: {
  skills: LibraryEntry[];
  connectors: LibraryEntry[];
  skillTotal: number;
  connectorTotal: number;
  /** How many of connectorTotal are Anthropic's, which the Organisation connectors tile leaves out. */
  connectorAnthropic: number;
  /** Epoch seconds of the earliest use counted. */
  since: number | null;
  onVote: (id: number) => void;
}) {
  const [tab, setTab] = useState<'skills' | 'connectors'>('skills');
  const showProducts = openaiOnBoard([...skills, ...connectors]);
  const [skillPage, setSkillPage] = useState(0);
  const [connectorPage, setConnectorPage] = useState(0);
  const [openId, setOpenId] = useState<number | null>(null);

  const allEntries = tab === 'skills' ? skills : connectors;
  const page = tab === 'skills' ? skillPage : connectorPage;
  const setPage = tab === 'skills' ? setSkillPage : setConnectorPage;
  const totalPages = Math.ceil(allEntries.length / TAB_PAGE_SIZE);
  const entries = allEntries.slice(page * TAB_PAGE_SIZE, (page + 1) * TAB_PAGE_SIZE);
  const globalOffset = page * TAB_PAGE_SIZE;
  // The most used of the list, wherever the chosen sort puts it.
  const max = Math.max(1, ...allEntries.map(e => e.invocation_count));

  return (
    <section className="bg-white border border-[#EAEAEA] rounded-[14px] min-w-0" onClick={() => setOpenId(null)}>
      <PanelTabs
        label="Skills and connectors"
        tabs={[
          { value: 'skills' as const, label: <>Skills <span className="tabular-nums text-[#8F8F8F]">{skillTotal}</span></> },
          { value: 'connectors' as const, label: <>Connectors <span className="tabular-nums text-[#8F8F8F]">{connectorTotal}{connectorAnthropic > 0 ? ` (${connectorAnthropic} from Anthropic)` : ''}</span></> },
        ]}
        value={tab}
        onChange={t => { setTab(t); setOpenId(null); }}
        right={[sinceLabel(since), 'Whole organisation'].filter(Boolean).join(' · ')}
      />

      {allEntries.length === 0 ? (
        <div className="p-4"><Muted>No {tab} on the board yet.</Muted></div>
      ) : (
        <div className="overflow-x-auto">
          <table className={T.table}>
            <tbody>
              {entries.map((e, i) => {
                const barPct = Math.round((e.invocation_count / max) * 100);
                const rw = e.type === 'connector' ? readWriteLine(e) : null;
                const eligible = e.is_published === 1 && !!e.install_guide;
                return (
                  <tr key={e.id} className={cx(T.row, 'first:border-t-0')} onClick={ev => ev.stopPropagation()}>
                    <td className="pl-4 pr-1 py-2.5 align-top w-6 text-[#8F8F8F] tabular-nums">{globalOffset + i + 1}</td>
                    <td className="px-2 py-2.5 align-top min-w-0">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <Link href={`/library/${e.id}`} className="font-mono text-[13px] font-medium text-[#0A0A0A] hover:underline break-all">
                          {fmt(e.name)}
                        </Link>
                        <ProductTags e={e} show={showProducts} />
                        {e.author_name && <span className="text-[13px] text-[#666666]">by {e.author_name}</span>}
                        {e.is_published === 0 && (
                          <Link
                            href={`/library/submit?name=${encodeURIComponent(e.name)}&type=${e.type}`}
                            className="text-[13px] font-medium text-[#1F6F8B] hover:underline"
                          >
                            Unclaimed
                          </Link>
                        )}
                      </div>
                      {e.description && <div className="text-[#666666] mt-0.5 line-clamp-2">{e.description}</div>}
                      {rw && <div className="text-[13px] text-[#8F8F8F] mt-0.5 tabular-nums">{rw}</div>}
                      <div className="mt-1.5 max-w-[360px]"><Bar pct={barPct} tone="measured" /></div>
                    </td>
                    <td className="px-2 py-2.5 align-top text-right whitespace-nowrap tabular-nums">
                      <div className="font-medium">{num(e.invocation_count)}×</div>
                      <div className="text-[13px] text-[#8F8F8F]">{num(e.user_count)} {e.user_count === 1 ? 'user' : 'users'}</div>
                    </td>
                    <td className="pl-2 pr-4 py-2.5 align-top text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <div className="relative">
                          <InstallButton
                            eligible={eligible}
                            open={openId === e.id}
                            onToggle={() => setOpenId(openId === e.id ? null : e.id)}
                          />
                          {openId === e.id && (
                            <InstallPanel entry={e} align="right" onClose={() => setOpenId(null)} />
                          )}
                        </div>
                        <VoteButton voted={!!e.user_voted} count={e.vote_count} onClick={() => onVote(e.id)} />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <div className="px-4 py-2.5 border-t border-[#F2F2F2] flex items-center gap-3 text-[13px] text-[#666666]">
          <span className="tabular-nums">{page + 1} of {totalPages} · {num(allEntries.length)} total</span>
          <span className="ml-auto flex items-center gap-3">
            <button
              type="button"
              onClick={() => { setPage(p => Math.max(0, p - 1)); setOpenId(null); }}
              disabled={page === 0}
              className={cx(B.link, 'inline-flex items-center gap-1 disabled:cursor-not-allowed disabled:text-[#B3B3B3] disabled:no-underline')}
            >
              <LineIcon d={ICON.prev} />
              Previous
            </button>
            <button
              type="button"
              onClick={() => { setPage(p => Math.min(totalPages - 1, p + 1)); setOpenId(null); }}
              disabled={page >= totalPages - 1}
              className={cx(B.link, 'inline-flex items-center gap-1 disabled:cursor-not-allowed disabled:text-[#B3B3B3] disabled:no-underline')}
            >
              Next
              <LineIcon d={ICON.next} />
            </button>
          </span>
        </div>
      )}
    </section>
  );
}
