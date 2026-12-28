// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { Panel, T, Muted } from '@/components/precision/ui';
import { withTierNames, tierNamesOr, type TierNames } from '@/lib/pulse/tier-names';
import { STRIPPED_MARKER, REMOVED_TEXT } from '@/lib/retention/marker';
import { cleanTitle } from '@/lib/pulse/capability-title';

interface CapabilityEvent {
  id: number;
  title: string;
  body: string | null;
  tier: number | null;
  detected_at: number;
  confirmed_at: number | null;
  user_id: string;
  display_name: string | null;
  email: string;
  team_id: string | null;
  department: string | null;
  content_preview?: string | null;
}

// Shared with the capability ledger export (lib/pulse/capability-title.ts).
export { cleanTitle };

interface CapabilityLogProps {
  events: CapabilityEvent[];
  /** How many are confirmed in all: the list holds only the newest. */
  total?: number | null;
  /** What this customer calls each tier, for stored text that names a tier by number. */
  names?: TierNames | null;
}

function formatDate(ts: number | null): string {
  if (!ts) return 'not recorded';
  return new Date(ts * 1000).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
}

export default function CapabilityLog({ events, total, names }: CapabilityLogProps) {
  return (
    <Panel
      title="Confirmed new ways of working"
      subtitle={events.length === 0 ? undefined : total != null && total > events.length ? `The newest ${events.length} of ${total.toLocaleString('en-GB')} confirmed` : `${events.length} confirmed`}
      flush={events.length > 0}
    >
      {events.length === 0 ? (
        <Muted>
          None confirmed yet. A candidate appears when the classifier finds a new way of working,
          and the person or an admin confirms it.
        </Muted>
      ) : (
        <div className="overflow-x-auto">
          <table className={`${T.table} min-w-[600px]`}>
            <thead>
              <tr className={T.headRow}>
                <th scope="col" className={T.th}>Date</th>
                <th scope="col" className={T.th}>What it is</th>
                <th scope="col" className={T.th}>Person</th>
                <th scope="col" className={T.th}>Department</th>
                <th scope="col" className={T.thRight}>Tier</th>
              </tr>
            </thead>
            <tbody>
              {events.map(ev => (
                <tr key={ev.id} className={T.row}>
                  <td className={`${T.tdMute} whitespace-nowrap tabular-nums`}>{formatDate(ev.confirmed_at ?? ev.detected_at)}</td>
                  <td className={`${T.td} max-w-sm`}>
                    <p className="m-0 font-medium text-[#0A0A0A]">{cleanTitle(ev.title)}</p>
                    {ev.content_preview && (
                      <p className="m-0 mt-0.5 text-[13px] text-[#666666] line-clamp-2">
                        {ev.content_preview === STRIPPED_MARKER ? REMOVED_TEXT : <>&ldquo;{ev.content_preview.slice(0, 180)}&rdquo;</>}
                      </p>
                    )}
                    {!ev.content_preview && ev.body && (
                      <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F] line-clamp-2">{withTierNames(ev.body, names)}</p>
                    )}
                  </td>
                  <td className={`${T.td} whitespace-nowrap`}>{ev.display_name ?? ev.email}</td>
                  <td className={`${T.tdMute} whitespace-nowrap`}>{ev.department ?? ev.team_id ?? 'No department'}</td>
                  <td className={`${T.td} text-right`}>
                    {ev.tier ? (
                      <span className={`text-[12px] px-1.5 py-0.5 rounded-[6px] whitespace-nowrap ${
                        ev.tier === 3 ? 'bg-[#1F6F8B] text-white' :
                        ev.tier === 2 ? 'bg-[#6BA3B8] text-[#1F6F8B]' :
                        'bg-[#CCD1DB] text-[#1F6F8B]'
                      }`} title="Tier is AI-judged">
                        {[tierNamesOr(names).t1, tierNamesOr(names).t2, tierNamesOr(names).t3][ev.tier - 1] ?? `Tier ${ev.tier}`}
                      </span>
                    ) : 'not judged'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
