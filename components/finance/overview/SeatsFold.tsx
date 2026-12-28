// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Seats and licences, folded: the ChatGPT licence and unused Claude seats, for the current month.
import { Panel, Muted, LOAD_FAILED } from '@/components/precision/ui';
import FinopsFold from '@/components/finance/FinopsFold';
import { fmtUsd, fmtUsd0 } from './helpers';
import type { ChargebackReport } from './types';

export default function SeatsFold({ report, isCurrentMonth, openai, claudeShown }: {
  report: ChargebackReport;
  isCurrentMonth: boolean;
  openai: boolean;
  claudeShown: boolean;
}) {
  const seatsShown = (report.chatgptSeats != null && isCurrentMonth) || (report.seats != null && isCurrentMonth && claudeShown);
  // Seats known but a past month, or failed to load: the fold still shows and says which.
  const seatsFailed = (report.failed ?? []).includes('seats');
  const seatsKnown = report.chatgptSeats != null || (report.seats != null && claudeShown);

  return seatsShown ? (
    <FinopsFold title="Seats and licences">
      <Panel>
        <div className="flex flex-col gap-2 text-[13px]">
          {report.chatgptSeats != null && isCurrentMonth && (
            <p className="m-0 text-[#4D4D4D]">
              {report.chatgptSeats.monthlyLicenceUsd != null ? (
                <>
                  ChatGPT licence: {report.chatgptSeats.licensed} seats at {fmtUsd(report.chatgptSeats.monthlyPriceUsd ?? 0)} a month, {fmtUsd0(report.chatgptSeats.monthlyLicenceUsd)}.
                  OpenAI charges it apart from usage, so it is not in the figures above.
                </>
              ) : (
                <>ChatGPT: {report.chatgptSeats.licensed} seats. Add the seat price in Admin → System → FinOps to see the licence cost.</>
              )}
              {' '}{report.chatgptSeats.activeUsers30d > report.chatgptSeats.licensed
                ? `${report.chatgptSeats.activeUsers30d} people used ChatGPT in the last 30 days, more than the ${report.chatgptSeats.licensed} seats entered.`
                : `${report.chatgptSeats.activeUsers30d} of ${report.chatgptSeats.licensed} seats used ChatGPT in the last 30 days.`}
            </p>
          )}
          {report.seats != null && isCurrentMonth && claudeShown && (
            <p className="m-0 text-[#4D4D4D]">
              {report.seats.activeUsers30d > report.seats.licensed ? (
                `${report.seats.activeUsers30d} people used Claude in the last 30 days, more than the ${report.seats.licensed} licensed seats.`
              ) : report.seats.unused === 0 ? (
                openai ? 'All licensed Claude seats active in the last 30 days.' : 'All licensed seats active in the last 30 days.'
              ) : (
                <>
                  {report.seats.unused} of {report.seats.licensed} licensed {openai ? 'Claude ' : ''}seats unused in the last 30 days
                  {report.seats.estUnusedUsd != null && (
                    <span className="text-[#1F6F8B]">
                      {' '}(about {fmtUsd0(report.seats.estUnusedUsd)} a month, estimate, for visibility, not billing)
                    </span>
                  )}
                </>
              )}
            </p>
          )}
        </div>
      </Panel>
    </FinopsFold>
  ) : seatsKnown || seatsFailed ? <FinopsFold title="Seats and licences"><Panel><Muted>{isCurrentMonth ? LOAD_FAILED : 'Only for the current month.'}</Muted></Panel></FinopsFold> : null;
}
