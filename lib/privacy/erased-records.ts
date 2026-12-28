// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Takes an erased person out of the places that hold finished text rather than rows keyed to them:
// closed FinOps months (chargeback_periods.snapshot_json), saved reports, coaching actions a team lead
// marked done ("Ask <name> to show the team..."), decisions, questions to Ask the data, and alerts
// about no one person that name them (a data export, an unusual pattern). They become "Erased person"; every
// amount and total stays exactly as it was.
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { and, eq, isNotNull, like, lte, ne, sql, type SQL } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import { getTypedClient } from '@/lib/db/client';
import { rawAll } from '@/lib/db/raw';
import { withTx } from '@/lib/db/with-tx';
import { ERASED_NAME, newErasedId } from './erased-label';

export const ERASURE_ALERT_TITLE = 'User data erased (GDPR)';

type Client = Awaited<ReturnType<typeof getTypedClient>>;

export interface ErasedPerson {
  userId: string;
  /** Every name they are known by (monitored record, sign-in account). */
  names: string[];
  emails: string[];
}

/** The erasure alert's text: the identifier as evidence, never the name. */
export function erasureAlertText(userId: string, at: string): string {
  return `All data for user ${userId} permanently deleted by admin on ${at}. Reason: GDPR erasure request.`;
}

/** Replaces the person's rows in a closed month's snapshot. Null when they are not in it. */
export function eraseFromSnapshot(snapshotJson: string, userId: string, replacementId: string): string | null {
  let found = false;
  const report = JSON.parse(snapshotJson) as unknown;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    if (o.userId === userId) {
      found = true;
      o.userId = replacementId;
      if ('displayName' in o) o.displayName = ERASED_NAME;
      if ('email' in o) o.email = null;
    }
    Object.values(o).forEach(visit);
  };
  visit(report);
  return found ? JSON.stringify(report) : null;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Names a report uses for itself: a person known only by one of them is left in, not cut out of every line.
const REPORT_WORDS = ['Claude', 'Cowork', 'Code', 'Codex', 'Chat', 'Work', 'ChatGPT', 'Claude Code', 'Claude Cowork', 'Claude Chat', 'Command Centre'];

/**
 * Replaces the person's emails, id and names wherever they stand as whole words.
 *
 * A name that is also one of `labels` (departments, cost centres) or a product is left: many names
 * are made from an address such as finance@ or customer.success@. A one-word name is replaced with
 * its capital only ("Mark" is a person, "mark" a verb), and never as the start of someone else's
 * full name ("Mark Smith").
 */
export function eraseFromText(text: string, person: ErasedPerson, labels: readonly string[] = []): string {
  const whole = (s: string) =>
    new RegExp(`(?<![\\p{L}\\p{N}_@.+-])${escapeRegExp(s)}(?![\\p{L}\\p{N}_@+-]|\\.[\\p{L}\\p{N}])`, 'giu');
  const fullName = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(s)}(?![\\p{L}\\p{N}])`, 'giu');
  const oneWord = (s: string) => new RegExp(`(?<![\\p{L}\\p{N}@.+-])${escapeRegExp(s)}(?![\\p{L}\\p{N}@+-]|\\.[\\p{L}\\p{N}]| \\p{Lu})`, 'gu');
  const taken = new Set([...REPORT_WORDS, ...labels].map(l => l.trim().toLowerCase()));
  let out = text;
  for (const s of [...person.emails, person.userId].filter(Boolean)) out = out.replace(whole(s), ERASED_NAME);
  // Longest first, so a full name goes before a shorter form of it.
  for (const s of [...person.names].filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (taken.has(s.toLowerCase())) continue;
    out = out.replace(/\s/.test(s) ? fullName(s) : oneWord(s), ERASED_NAME);
  }
  return out;
}

/** The same value with `clean` applied to every piece of text in it; keys and numbers stay. */
function mapText(value: unknown, clean: (text: string) => string): unknown {
  if (typeof value === 'string') return clean(value);
  if (Array.isArray(value)) return value.map(v => mapText(v, clean));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapText(v, clean)]));
  return value;
}

/** Stored JSON with `clean` applied inside its text values, so it always stays valid JSON. */
function cleanJson(json: string, clean: (text: string) => string): string {
  try { return JSON.stringify(mapText(JSON.parse(json), clean)); } catch { return clean(json); }
}

/** Department and cost centre names in use. */
async function labelsInUse(tx: Client): Promise<string[]> {
  const rows = await rawAll<{ label: string }>(tx, sql`SELECT DISTINCT department AS label FROM users WHERE department IS NOT NULL
    UNION SELECT DISTINCT department FROM admin_users WHERE department IS NOT NULL
    UNION SELECT name FROM chargeback_cost_centres`);
  return rows.map(r => r.label);
}

/** `before`: only records finished by then (for people erased before this release). */
export async function eraseFromFinishedRecords(tx: Client, person: ErasedPerson, before?: number): Promise<void> {
  const cp = schema.chargebackPeriods;
  const months = await tx.select({ period: cp.period, snapshot: cp.snapshot_json }).from(cp)
    .where(and(isNotNull(cp.snapshot_json), sql`position(${person.userId} in ${cp.snapshot_json}) > 0`,
      before === undefined ? undefined : lte(cp.closed_at, before)));
  const replacementId = newErasedId();
  for (const m of months) {
    const next = eraseFromSnapshot(m.snapshot!, person.userId, replacementId);
    if (next) await tx.update(cp).set({ snapshot_json: next }).where(eq(cp.period, m.period));
  }

  const labels = await labelsInUse(tx);
  const clean = (text: string) => eraseFromText(text, person, labels);
  const r = schema.reports;
  const terms = [...person.names, ...person.emails, person.userId].filter(Boolean);
  const mentions = sql.join(terms.map((t): SQL => sql`position(lower(${t}) in lower(${r.content_md} || ' ' || COALESCE(${r.content_summary}, '') || ' ' || COALESCE(${r.generated_by}, ''))) > 0`), sql` OR `);
  const reports = await tx.select({ id: r.id, md: r.content_md, summary: r.content_summary, by: r.generated_by }).from(r)
    .where(and(sql`(${mentions})`, before === undefined ? undefined : lte(r.generated_at, before)));
  for (const row of reports) {
    await tx.update(r).set({
      content_md: clean(row.md),
      content_summary: row.summary === null ? null : clean(row.summary),
      generated_by: row.by === null ? null : clean(row.by),
    }).where(eq(r.id, row.id));
  }

  const anyNamed = (...cols: AnyPgColumn[]) => sql`(${sql.join(terms.flatMap(t => cols.map((c): SQL => sql`position(lower(${t}) in lower(COALESCE(${c}, ''))) > 0`)), sql` OR `)})`;
  const cleanOrNull = (text: string | null) => (text === null ? null : clean(text));

  // Coaching actions marked done, in both Pulses: the action and its figures stay, without the name.
  const c = schema.coachingActions;
  for (const row of await tx.select({ surface: c.surface, department: c.department, key: c.action_key, text: c.action_text, note: c.note }).from(c)
    .where(and(anyNamed(c.action_text, c.note), before === undefined ? undefined : lte(c.done_at, before)))) {
    await tx.update(c).set({ action_text: clean(row.text), note: cleanOrNull(row.note) })
      .where(and(eq(c.surface, row.surface), eq(c.department, row.department), eq(c.action_key, row.key)));
  }

  // Decisions: the card as it stood that day, and the note typed beside it.
  const d = schema.decisionLog;
  for (const row of await tx.select({ card: d.card, department: d.department, headline: d.headline, figures: d.figures_json, note: d.note }).from(d)
    .where(and(anyNamed(d.headline, d.figures_json, d.note), before === undefined ? undefined : lte(d.decided_at, before)))) {
    await tx.update(d).set({ headline: clean(row.headline), figures_json: cleanJson(row.figures, clean), note: cleanOrNull(row.note) })
      .where(and(eq(d.card, row.card), eq(d.department, row.department)));
  }

  // Questions to Ask the data, and the lookups made for them. Answers are never stored.
  const q = schema.askLog;
  for (const row of await tx.select({ id: q.id, question: q.question, lookups: q.lookups_json }).from(q)
    .where(and(anyNamed(q.question, q.lookups_json), before === undefined ? undefined : lte(q.asked_at, before)))) {
    await tx.update(q).set({ question: clean(row.question), lookups_json: cleanJson(row.lookups, clean) }).where(eq(q.id, row.id));
  }

  // Alerts keep the identifier, as evidence; the erasure alert is worded without a name.
  const a = schema.alerts;
  const known = [...person.names, ...person.emails].filter(Boolean);
  if (known.length === 0) return;
  const named = sql.join(known.map((t): SQL => sql`position(lower(${t}) in lower(${a.title} || ' ' || ${a.explanation} || ' ' || COALESCE(${a.raw_evidence}::text, ''))) > 0`), sql` OR `);
  const alerts = await tx.select({ id: a.id, title: a.title, text: a.explanation, evidence: sql<string | null>`${a.raw_evidence}::text` }).from(a)
    .where(and(sql`(${named})`, ne(a.title, ERASURE_ALERT_TITLE), before === undefined ? undefined : lte(a.generated_at, before)));
  const nameOnly = (text: string) => eraseFromText(text, { ...person, userId: '' }, labels);
  for (const row of alerts) {
    await tx.update(a).set({
      title: nameOnly(row.title), explanation: nameOnly(row.text),
      ...(row.evidence === null ? {} : { raw_evidence: sql`${JSON.stringify(mapText(JSON.parse(row.evidence), nameOnly))}::jsonb` }),
    }).where(eq(a.id, row.id));
  }
}

/**
 * People erased before 1.8.4: their erasure alert still names them, so it says who to take out of
 * the months and reports finished before it, and is then reworded without the name. Runs with the
 * retention job; once every old alert is reworded it finds nothing.
 */
export async function clearEarlierErasures(): Promise<number> {
  const client = await getTypedClient();
  const a = schema.alerts;
  const rows = await client.select({ id: a.id, text: a.explanation, at: a.generated_at }).from(a)
    .where(and(eq(a.title, ERASURE_ALERT_TITLE), like(a.explanation, 'All data for % (%) permanently deleted by admin on %')));
  let cleared = 0;
  for (const row of rows) {
    const m = /^All data for ([\s\S]*) \(([^()]+)\) permanently deleted by admin on (\S+)\. Reason:/.exec(row.text ?? '');
    if (!m) continue;
    const [, label, userId, at] = m;
    const isEmail = label.includes('@');
    await withTx(client, async (tx) => {
      await eraseFromFinishedRecords(tx, {
        userId,
        names: isEmail || label === userId ? [] : [label],
        emails: isEmail ? [label] : [],
      }, Number(row.at));
      await tx.update(a).set({ explanation: erasureAlertText(userId, at) }).where(eq(a.id, row.id));
    });
    cleared++;
  }
  return cleared;
}
