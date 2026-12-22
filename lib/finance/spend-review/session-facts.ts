// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// What is known about each session besides its cost: kind of work, tier, tools and time.
import { and, eq, sql } from 'drizzle-orm';
import { schema } from '@/lib/db/schema';
import type { ReviewSession } from '@/lib/finance/spend-review/types';
import { type Client, inChunks, anyOf } from '@/lib/finance/spend-review/batches';

export async function codeWorkTypes(client: Client, sessionIds: string[]): Promise<Map<string, { workType: string; tier: number }>> {
  const csc = schema.codeSessionClassifications;
  const rows = await inChunks(sessionIds, part => client
    .select({ session_id: csc.session_id, work_type: csc.work_type, tier: csc.tier })
    .from(csc)
    .where(and(anyOf(csc.session_id, part), eq(csc.status, 'classified'))));
  return new Map(rows.map(r => [r.session_id, { workType: r.work_type, tier: Number(r.tier) }]));
}

export async function coworkTiers(client: Client, sessionIds: string[]): Promise<Map<string, number>> {
  const pc = schema.pulseClassifications;
  const rows = await inChunks(sessionIds, part => client
    .select({ session_id: pc.msg_session_id, tier: sql<string>`MAX(${pc.tier})` })
    .from(pc)
    .where(and(anyOf(pc.msg_session_id, part), eq(pc.classifier_status, 'classified')))
    .groupBy(pc.msg_session_id));
  return new Map(rows.map(r => [r.session_id as string, Number(r.tier)]));
}

/** Whether each Cowork session produced a file; null when that was not measured. */
export async function producedOutput(client: Client, sessionIds: string[]): Promise<Map<string, boolean | null>> {
  const cws = schema.coworkSessionStats;
  const rows = await inChunks(sessionIds, part => client
    .select({ session_id: cws.session_id, produced: cws.produced_output })
    .from(cws).where(anyOf(cws.session_id, part)));
  return new Map(rows.map(r => [r.session_id, r.produced == null ? null : Number(r.produced) === 1]));
}

export async function sessionTools(client: Client, sessionIds: string[]): Promise<Map<string, { userId: string; skills: Set<string>; connectors: Set<string> }>> {
  const out = new Map<string, { userId: string; skills: Set<string>; connectors: Set<string> }>();
  const get = (sid: string, uid: string) => {
    let e = out.get(sid);
    if (!e) { e = { userId: uid, skills: new Set(), connectors: new Set() }; out.set(sid, e); }
    return e;
  };
  const csi = schema.coworkSkillInvocations;
  const cmi = schema.coworkMcpInvocations;
  const skills = await inChunks(sessionIds, part => client.selectDistinct({ session_id: csi.session_id, user_id: csi.user_id, name: csi.skill_name }).from(csi).where(anyOf(csi.session_id, part)));
  for (const r of skills) get(r.session_id, r.user_id).skills.add(r.name);
  const conns = await inChunks(sessionIds, part => client.selectDistinct({ session_id: cmi.session_id, user_id: cmi.user_id, name: cmi.mcp_server }).from(cmi).where(anyOf(cmi.session_id, part)));
  for (const r of conns) get(r.session_id, r.user_id).connectors.add(r.name);
  return out;
}

/** The work-level span and active time, from the sessions in it. */
export function sessionSpan(sessions: ReviewSession[]): { activeSecs: number | null; firstAt: number | null; lastAt: number | null } {
  const measured = sessions.filter(s => s.activeSecs !== null);
  const starts = sessions.map(s => s.startedAt).filter((v): v is number => v !== null);
  const ends = sessions.map(s => s.endedAt ?? s.startedAt).filter((v): v is number => v !== null);
  return {
    activeSecs: measured.length ? measured.reduce((a, s) => a + (s.activeSecs ?? 0), 0) : null,
    firstAt: starts.length ? Math.min(...starts) : null,
    lastAt: ends.length ? Math.max(...ends) : null,
  };
}
