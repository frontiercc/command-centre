// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * The people behind a Work Pulse headline figure, opened from its "See who" link: who only hands
 * over administrative work, or who the frontier work rests on. Same window and the same All /
 * Claude / ChatGPT view as the card, and the same count. Names and departments only.
 */
'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { PageBody, Toolbar, Panel, Notice, Muted, T, Tag } from '@/components/precision/ui';
import { useVendor, VendorSwitch } from '@/components/shared/VendorSwitch';
import { useSessionAccess } from '@/components/shared/useSessionRole';
import { WORK_PULSE_VENDOR_LABELS } from '@/lib/dashboard/vendor';
import { tierNamesOr, deepWords, type TierNames } from '@/lib/pulse/tier-names';

interface PersonRow {
  userId: string; name: string; department: string | null; product: 'claude' | 'openai' | 'both'; tasks: number; share: number | null;
}
interface PeopleData { list: 'admin-only' | 'frontier-half'; window: 'quarter' | 'month'; vendor: string; openaiPresent?: boolean; start: number; end: number; people: PersonRow[]; tooLittle?: number; departmentOnly: string | null; tierNames?: TierNames | null }

const PRODUCT: Record<PersonRow['product'], string> = { claude: 'Claude', openai: 'ChatGPT', both: 'Claude and ChatGPT' };
const day = (s: number) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

function PeopleInner() {
  const params = useSearchParams();
  const list = params.get('list') === 'frontier-half' ? 'frontier-half' : 'admin-only';
  const windowParam = params.get('window') === 'quarter' ? 'quarter' : 'month';
  const [vendor, setVendor, vendorReady] = useVendor();
  // Kept while another view loads, so the switch does not come and go.
  const [openaiPresent, setOpenaiPresent] = useState(false);
  const [data, setData] = useState<PeopleData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!vendorReady) return;
    setData(null);
    setError(null);
    let current = true; // false once another view is chosen: its answer is not this one's
    fetch(`/api/pulse/people?list=${list}&window=${windowParam}&vendor=${vendor}`)
      .then(async r => { if (!r.ok) { const b = await r.json().catch(() => null); throw new Error(b?.message || b?.error || "Couldn't load this page. Try again."); } return r.json(); })
      .then((d: PeopleData) => { if (current) { setData(d); setOpenaiPresent(d.openaiPresent ?? false); } })
      .catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [list, windowParam, vendor, vendorReady]);

  const t = tierNamesOr(data?.tierNames ?? undefined);
  const title = list === 'admin-only' ? `People who only hand over ${t.t1.toLowerCase()} work` : `Who the ${t.t3.toLowerCase()} work rests on`;
  const back = windowParam === 'quarter' ? { href: '/pulse/cio', label: 'Back to Work Pulse' } : { href: '/', label: 'Back to the Dashboard' };
  const both = data?.list === 'frontier-half' && new Set(data.people.map(p => p.product)).size > 1;
  const canOpen = useSessionAccess().can('pulse.users');

  return (
    <>
      <TopBar title="People behind the figures" subtitle={title} />
      <PageBody>
        <Toolbar left={<Link href={back.href} className="text-[13px] font-medium text-[#1F6F8B] hover:underline w-fit">{back.label}</Link>}>
          <VendorSwitch vendor={vendor} onChange={setVendor} openaiPresent={openaiPresent} labels={WORK_PULSE_VENDOR_LABELS} />
        </Toolbar>
        {error ? <Notice tone="error">{error}</Notice> : !data ? <LoadingSpinner /> : (
          <Panel
            title={title}
            badge={<Tag tone="neutral">AI-judged</Tag>}
            subtitle={`${day(data.start)} to ${day(data.end - 1)}${data.departmentOnly ? ` · ${data.departmentOnly} only` : ''}`}
            flush
          >
            <p className="m-0 px-4 py-3 text-[14px] text-[#333333] border-b border-[#F2F2F2]">
              {data.list === 'admin-only'
                ? <>{data.people.length.toLocaleString('en-GB')} {data.people.length === 1 ? 'person' : 'people'} had at least five tasks judged in this period, and none of them, in any product, was {deepWords(data.tierNames ?? undefined)}.{data.tooLittle ? <> Another {data.tooLittle.toLocaleString('en-GB')} {data.tooLittle === 1 ? 'person has' : 'people have'} too little judged work to say, so they are not listed.</> : null}</>
                : <>{data.people.length.toLocaleString('en-GB')} {data.people.length === 1 ? 'person does' : 'people do'} half of the {t.t3.toLowerCase()} work{both ? ' on each product' : ''}. If they left, that work would be at risk.</>}
              {both && <> A person using both Claude and ChatGPT appears once for each, as the card counts them.</>}
            </p>
            {data.people.length === 0 ? (
              <div className="p-4"><Muted>Nobody in this period.</Muted></div>
            ) : (
              <table className={T.table}>
                <thead>
                  <tr className={T.headRow}>
                    <th className={T.th}>Person</th>
                    <th className={T.th}>Department</th>
                    <th className={T.th}>Product</th>
                    <th className={T.thRight}>{data.list === 'admin-only' ? 'Tasks judged' : `${t.t3} tasks`}</th>
                    {data.list === 'frontier-half' && <th className={T.thRight}>Share of the {t.t3.toLowerCase()} work</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.people.map(p => (
                    <tr key={`${p.userId}:${p.product}`} className={T.row}>
                      <td className={T.td}>
                        {canOpen
                          ? <Link href={`/pulse/users?userId=${encodeURIComponent(p.userId)}`} className="text-[#0A0A0A] font-medium hover:text-[#1F6F8B] hover:underline">{p.name}</Link>
                          : <span className="text-[#0A0A0A] font-medium">{p.name}</span>}
                      </td>
                      <td className={T.tdMute}>{p.department ?? 'No department'}</td>
                      <td className={T.tdMute}>{PRODUCT[p.product]}</td>
                      <td className={T.tdRight}>{p.tasks.toLocaleString('en-GB')}</td>
                      {data.list === 'frontier-half' && <td className={T.tdRight}>{p.share === null ? 'not measured' : `${Math.round(p.share * 100)}%`}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        )}
      </PageBody>
    </>
  );
}

export default function PeoplePage() {
  return <Suspense fallback={<LoadingSpinner />}><PeopleInner /></Suspense>;
}
