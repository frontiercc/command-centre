// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Adaptive Cards for Microsoft Teams: a high-priority alert and the weekly
 * digest. Pure, no data access. Same content as the Slack renderers
 * (lib/alerts/render-slack.ts, lib/digest/render.ts): an alert never carries
 * its evidence, and the digest's null discipline is kept (unpriced spend reads
 * "not priced", a missing section is left out).
 */
import type { Alert } from '@/lib/db/queries';
import type { DigestData } from '@/lib/digest/build';
import { categoryForType, CATEGORY_LABELS } from '@/lib/alerts/categories';
import { humanTimeSentence } from '@/lib/pulse/human-time';
import { digestList, estimateCaveatLines, formatDateRange, formatDeltaPhrase, formatNumber, formatUsd, spendSplitText } from '@/lib/digest/render';
import type { AdaptiveCard } from '@/lib/teams/webhook';

const VERSION = '1.4';
const SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';
const TITLE_MAX = 140;
const TEXT_MAX = 2000;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}\u2026` : text);
/**
 * Teams draws "[words](address)" in a card as a link, so a file, model or use case named that way
 * could put a disguised link in an alert. A space between the two parts leaves it as plain words.
 */
const noHiddenLinks = (t: string) => t.replace(/\](?=[(\[:])/g, '] ');
const text = (t: string, extra: object = {}) => ({ type: 'TextBlock', text: noHiddenLinks(t), wrap: true, ...extra });
const heading = (t: string) => text(t, { weight: 'Bolder', spacing: 'Medium' });

/** `url` is null when no Hub address is saved: the card then has no button. */
function card(body: object[], url: string | null, label: string): AdaptiveCard {
  return {
    $schema: SCHEMA, type: 'AdaptiveCard', version: VERSION, body,
    ...(url ? { actions: [{ type: 'Action.OpenUrl', title: label, url }] } : {}),
    msteams: { width: 'Full' },
  };
}

export function renderAlertTeams(alert: Alert, hubUrl: string | null): AdaptiveCard {
  const when = new Date(alert.generated_at * 1000).toLocaleString('en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
  });
  return card([
    text(cut(alert.title, TITLE_MAX), { size: 'Medium', weight: 'Bolder', color: alert.severity === 'critical' ? 'Attention' : 'Warning' }),
    text(cut(alert.explanation, TEXT_MAX)),
    {
      type: 'FactSet',
      facts: [
        { title: 'Severity', value: alert.severity },
        { title: 'Category', value: CATEGORY_LABELS[categoryForType(alert.alert_type)] },
        { title: 'Raised', value: when },
      ],
    },
  ], hubUrl && `${hubUrl}/alerts`, 'View in Command Centre');
}

export function renderDigestTeams(data: DigestData, hubUrl: string | null): AdaptiveCard {
  const body: object[] = [text(`Your AI week: ${formatDateRange(data.weekStart, data.weekEnd)}`, { size: 'Large', weight: 'Bolder' })];
  if (data.code) {
    const c = data.code;
    const split = spendSplitText(c);
    body.push(heading('Developer Pulse'), {
      type: 'FactSet',
      facts: [
        { title: 'Spend', value: `${formatUsd(c.spendUsd)}${formatDeltaPhrase(c.spendDeltaPct)}${split ? ` · ${split}` : ''}` },
        { title: 'Commits / PRs', value: `${formatNumber(c.commits)} / ${formatNumber(c.prs)}` },
        { title: 'Engaged hours', value: c.engagedHours === null ? 'not measured' : `${c.engagedHours.toLocaleString('en-US')} hrs` },
        { title: 'Active users', value: formatNumber(c.activeUsers) },
      ],
    });
  }
  if (data.cowork) {
    const w = data.cowork;
    body.push(heading('Work Pulse'), {
      type: 'FactSet',
      facts: [
        { title: 'Classified work', value: `${formatNumber(w.classifiedEvents)}${formatDeltaPhrase(w.eventsDeltaPct)}` },
        { title: 'Tier-3 movement', value: `${formatNumber(w.tier3Count)}${formatDeltaPhrase(w.tier3DeltaPct)}` },
        { title: 'Active users', value: formatNumber(w.activeUsers) },
      ],
    });
  }
  if (data.useCases) {
    const lines: string[] = [];
    for (const u of data.useCases.atRisk) lines.push(`"${u.title}": ${u.quietWeeks} quiet week${u.quietWeeks === 1 ? '' : 's'}${u.owner ? ` · owner ${u.owner}` : ''}`);
    for (const t of data.useCases.newlyAdopted) lines.push(`"${t}" is now adopted`);
    for (const t of data.useCases.newlyAtRisk) lines.push(`"${t}" is now at risk`);
    if (lines.length) body.push(heading('Use cases needing attention'), text(digestList(lines).map(l => `- ${l}`).join('\n')));
  }
  if (data.humanTime) body.push(heading('By hand vs with Claude'), text(humanTimeSentence(data.humanTime, 'Last week')));
  if (data.coaching && data.coaching.length) {
    body.push(heading('Coaching opportunities'), text(digestList(data.coaching
      .map(c => `${c.dept}: ${formatNumber(c.count)} coaching ${c.count === 1 ? 'opportunity' : 'opportunities'}. Open the department page in Command Centre.`))
      .map(l => `- ${l}`).join('\n')));
  }
  if (data.anomaly) body.push(heading(`Anomaly (${data.anomaly.severity})`), text(cut(data.anomaly.title, 500)));
  if (data.briefingExcerpt) body.push(text(cut(data.briefingExcerpt, TEXT_MAX), { isSubtle: true, spacing: 'Medium' }));
  const caveats = data.code ? estimateCaveatLines(data.code) : [];
  if (caveats.length) body.push(text(caveats.join(' '), { isSubtle: true, size: 'Small' }));
  return card(body, hubUrl && `${hubUrl}/pulse/code`, 'Open Command Centre');
}
