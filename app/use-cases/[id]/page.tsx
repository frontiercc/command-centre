// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useEffect, useMemo, useState, useCallback } from 'react';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import Sparkline from '@/components/pulse/Sparkline';
import SpreadPanel, { type SpreadData } from '@/components/usecases/SpreadPanel';
import ImpactPanel, { type UseCaseImpact, type ImpactSummary } from '@/components/usecases/ImpactPanel';
import SkillDraftPanel, { type SkillDraftView } from '@/components/usecases/SkillDraftPanel';
import { buildActivateEvidenceLine, tierDepthLabel, humaniseMatchedSignals } from '@/lib/usecases/activate-evidence-format';
import { PageBody, Toolbar, Panel, PanelFoot, SubHead, T, Tag, Pill, B, Notice, Empty, Muted, cx, LOAD_FAILED } from '@/components/precision/ui';
import { useConnectedProducts } from '@/components/shared/VendorSwitch';
import { labelForUseCaseSurface } from '@/lib/usecases/dept-boxes';
import { DepartmentPicker, ProductPicker, useRealDepartments } from '@/components/usecases/ScopeFields';
import { sharedGet } from '@/components/shared/shared-get';
import { sortByLabel } from '@/lib/ui/alphabetical';
import { pageRole } from '@/lib/auth/nav-catalogue';

interface WeekActivity {
  weekStart: number;
  distinctUsers: number;
  sessionCount: number;
  matchedMessages: number;
  latestTier: number | null;
  lastSeenAt: number | null;
}

interface UseCase {
  id: string;
  title: string;
  description: string | null;
  ownerUserId: string | null;
  departments: string[];
  surfaces: string[];
  keywords: string[];
  skills: string[];
  connectors: string[];
  taskTypes: string[];
  origin: 'planned' | 'emergent' | 'ideated';
  status: 'candidate' | 'confirmed' | 'archived';
  /** Null for an archived use case: it is no longer tracked, so it has no stage. */
  lifecycle: 'not_seen' | 'piloting' | 'adopted' | 'at_risk' | null;
  captureMethod: string;
  sourceExcerpt: string | null;
  lastActivatedAt: number | null;
  activateResult: unknown | null;
  weeks: WeekActivity[];
  painPoint: string | null;
  valueHypothesis: string | null;
  baselineNote: string | null;
  kpiNote: string | null;
  strategic: number;
  spread?: SpreadData;
  impact: UseCaseImpact;
  impactSummary: ImpactSummary;
  liveEvidence: ActivateEvidence | null;
  skillDraft?: SkillDraftView | null;
  /** Whether finished sessions are being read: not with content analysis off, or with no Claude connected. */
  judging?: 'on' | 'content_off' | 'no_claude';
  /** Another live use case is judged on some of the same sessions, so archiving this one has them read again. */
  sharesSessionsWithOthers?: boolean;
}

interface ActivateEvidence {
  seen: boolean;
  distinctUsers: number;
  sessionCount: number;
  matchedMessages: number;
  typicalTier: number | null;
  lastSeenAt: number | null;
  windowDays: number;
  signals: string[];
}

interface UserOption {
  id: string;
  display_name?: string | null;
  email?: string | null;
}

const ORIGIN_LABEL: Record<UseCase['origin'], string> = {
  planned: 'Planned',
  emergent: 'Emergent',
  ideated: 'Ideated',
};

const STATUS_LABEL: Record<UseCase['status'], string> = {
  confirmed: 'Confirmed',
  candidate: 'Candidate',
  archived: 'Archived',
};

const LIFECYCLE_PILL: Record<string, { label: string; tone: 'good' | 'info' | 'warn' | 'neutral' }> = {
  adopted: { label: 'Adopted', tone: 'good' },
  piloting: { label: 'Piloting', tone: 'info' },
  at_risk: { label: 'At risk', tone: 'warn' },
  not_seen: { label: 'Not seen', tone: 'neutral' },
};

function toList(input: string): string[] {
  return input
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function userLabel(u: UserOption): string {
  return u.display_name || u.email || u.id;
}

const inputCls = cx(B.input, 'w-full');
const labelCls = 'block text-[13px] font-medium text-[#4D4D4D] mb-1';

export default function UseCaseDetailPage() {
  const router = useRouter();
  const params = useParams();
  const id = decodeURIComponent(String(params?.id ?? ''));
  const connected = useConnectedProducts();

  const [checked, setChecked] = useState(false);
  const [uc, setUc] = useState<UseCase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notEnabled, setNotEnabled] = useState(false);
  const [missing, setMissing] = useState(false);

  const realDepartments = useRealDepartments();
  const [editingAbout, setEditingAbout] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [departments, setDepartments] = useState<string[]>([]);
  const [surfaces, setSurfaces] = useState<string[]>([]);
  const [savingAbout, setSavingAbout] = useState(false);

  const [editingRule, setEditingRule] = useState(false);
  const [keywords, setKeywords] = useState('');
  const [skills, setSkills] = useState('');
  const [connectors, setConnectors] = useState('');
  const [savingRule, setSavingRule] = useState(false);

  const [editingCanvas, setEditingCanvas] = useState(false);
  const [painPoint, setPainPoint] = useState('');
  const [valueHypothesis, setValueHypothesis] = useState('');
  const [baselineNote, setBaselineNote] = useState('');
  const [kpiNote, setKpiNote] = useState('');
  const [savingCanvas, setSavingCanvas] = useState(false);

  const [users, setUsers] = useState<UserOption[]>([]);
  // Built once per list: typing in the page's other fields must not sort and draw everyone again.
  const ownerOptions = useMemo(() => sortByLabel(users, userLabel).map(u => <option key={u.id} value={u.id}>{userLabel(u)}</option>), [users]);
  const [savingOwner, setSavingOwner] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [savingStrategic, setSavingStrategic] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    sharedGet('/api/admin/session')
      .then(r => r.json())
      .then(data => {
        if (!data.authenticated) { router.replace('/'); return; }
        const role = pageRole(data.user, 'usecases.overview');
        if (role !== 'admin' && role !== 'manager') { router.replace('/'); return; }
        setChecked(true);
      })
      .catch(() => router.replace('/'));
  }, [router]);

  const load = useCallback(() => {
    if (!id) return;
    fetch(`/api/use-cases/${encodeURIComponent(id)}`)
      .then(async r => {
        if (r.status === 404) {
          const body = await r.json().catch(() => ({}));
          if (body.error === 'use_case_not_found') { setMissing(true); throw new Error('not enabled'); }
          setNotEnabled(true); throw new Error('not enabled');
        }
        if (!r.ok) throw new Error("Couldn't load this page. Try again.");
        return r.json();
      })
      .then((data: UseCase) => {
        // The edit fields are filled when an editor is opened, never here: reloading after another
        // change must not wipe what is being typed.
        setUc(data);
      })
      .catch(e => { if (e.message !== 'not enabled') setError(e.message); });
  }, [id]);

  useEffect(() => {
    if (checked) load();
  }, [checked, load]);

  // Lazy 7-day refresh of the AI-written impact summary — fire once in the
  // background when a stale summary exists, no user action required.
  useEffect(() => {
    if (!uc?.impactSummary?.text || uc.impactSummary.generatedAt == null) return;
    const nowS = Math.floor(Date.now() / 1000);
    if (uc.impactSummary.generatedAt >= nowS - 7 * 86400) return;
    let cancelled = false;
    fetch(`/api/use-cases/${encodeURIComponent(uc.id)}/impact-summary`, { method: 'POST' })
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (cancelled || !data) return;
        setUc(prev => (prev ? { ...prev, impactSummary: { text: data.summary, generatedAt: data.generatedAt } } : prev));
      })
      .catch(() => { /* background refresh — swallow, panel keeps the existing summary */ });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the use case id, not the whole uc object
  }, [uc?.id]);

  useEffect(() => {
    if (!checked) return;
    fetch('/api/users')
      .then(r => (r.ok ? r.json() : []))
      .then(setUsers)
      .catch(() => setUsers([]));
  }, [checked]);

  // Each editor starts from what is saved, so text left behind by Cancel never comes back.
  const editAbout = () => {
    if (!uc) return;
    setTitle(uc.title);
    setDescription(uc.description ?? '');
    setDepartments(uc.departments);
    setSurfaces(uc.surfaces);
    setEditingAbout(true);
  };
  const editRule = () => {
    if (!uc) return;
    setKeywords(uc.keywords.join(', '));
    setSkills(uc.skills.join(', '));
    setConnectors(uc.connectors.join(', '));
    setEditingRule(true);
  };
  const editCanvas = () => {
    if (!uc) return;
    setPainPoint(uc.painPoint ?? '');
    setValueHypothesis(uc.valueHypothesis ?? '');
    setBaselineNote(uc.baselineNote ?? '');
    setKpiNote(uc.kpiNote ?? '');
    setEditingCanvas(true);
  };

  const handleSaveAbout = async () => {
    if (!uc) return;
    setSavingAbout(true);
    setError(null);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), description: description.trim(), departments, surfaces }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Save failed');
      setEditingAbout(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingAbout(false);
    }
  };

  const handleSaveRule = async () => {
    if (!uc) return;
    setSavingRule(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keywords: toList(keywords),
          skills: toList(skills),
          connectors: toList(connectors),
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'Save failed');
      setEditingRule(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingRule(false);
    }
  };

  const handleSaveCanvas = async () => {
    if (!uc) return;
    setSavingCanvas(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          painPoint: painPoint.trim() || null,
          valueHypothesis: valueHypothesis.trim() || null,
          baselineNote: baselineNote.trim() || null,
          kpiNote: kpiNote.trim() || null,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Save failed');
      setEditingCanvas(false);
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSavingCanvas(false);
    }
  };

  const handleOwnerChange = async (ownerUserId: string) => {
    if (!uc) return;
    setSavingOwner(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ownerUserId: ownerUserId || null }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to set owner');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set owner');
    } finally {
      setSavingOwner(false);
    }
  };

  const handleToggleStrategic = async () => {
    if (!uc) return;
    const next = uc.strategic !== 1;
    // The Governance rollup only shows CONFIRMED strategic bets — a star on a
    // candidate would silently appear nowhere. Offer to confirm in the same
    // action.
    const body: Record<string, unknown> = { strategic: next };
    if (next && uc.status === 'candidate') {
      const alsoConfirm = window.confirm(
        `Strategic bets appear on the Governance page once the use case is confirmed. "${uc.title}" is still a candidate.\n\nConfirm it now as well?`
      );
      if (alsoConfirm) body.status = 'confirmed';
    }
    setSavingStrategic(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to update strategic bet');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update strategic bet');
    } finally {
      setSavingStrategic(false);
    }
  };

  const handleConfirmUseCase = async () => {
    if (!uc || uc.status !== 'candidate') return;
    setConfirming(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'confirmed' }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to confirm use case');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm use case');
    } finally {
      setConfirming(false);
    }
  };

  const handleToggleArchive = async () => {
    if (!uc) return;
    const archiving_ = uc.status !== 'archived';
    const confirmMsg = archiving_
      ? `Archive "${uc.title}"? It is hidden from the register by default, and sessions stop being judged against it. Its history so far is kept.${uc.judging === 'on' && uc.sharesSessionsWithOthers ? ' Claude will re-read its last 13 weeks of sessions for the other use cases, which uses your Claude budget.' : ''}`
      : `Un-archive "${uc.title}"? It returns to Confirmed with the history it still has, and sessions are judged against it again.${uc.judging === 'on' ? ' Claude will re-read the last 13 weeks of sessions, which uses your Claude budget.' : ''}`;
    if (!window.confirm(confirmMsg)) return;

    setArchiving(true);
    try {
      const res = await fetch(`/api/use-cases/${encodeURIComponent(uc.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: archiving_ ? 'archived' : 'confirmed' }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Failed to update status');
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update status');
    } finally {
      setArchiving(false);
    }
  };

  if (!checked || (!uc && !error && !notEnabled && !missing)) {
    return (
      <>
        <TopBar title="Use Case" />
        <LoadingSpinner />
      </>
    );
  }

  // A missing use case ('use_case_not_found') says so; the plain 404 below is
  // only Use Cases switched off.
  if (missing) {
    return (
      <>
        <TopBar title="Use Case" />
        <PageBody>
          <Empty title="This use case doesn't exist">
            It may have been deleted, or the link may be wrong. <Link href="/use-cases" className={B.link}>Back to the register</Link>
          </Empty>
        </PageBody>
      </>
    );
  }

  // A plain 404 (no use_case_not_found) means Use Cases is switched off.
  if (notEnabled) {
    return (
      <>
        <TopBar title="Use Case" />
        <PageBody>
          <Empty title="Use Cases is not enabled on this instance">
            An admin can enable it under Admin → Use Cases.
          </Empty>
        </PageBody>
      </>
    );
  }

  if (error && !uc) {
    return (
      <>
        <TopBar title="Use Case" />
        <PageBody>
          <Notice tone="error">{error}</Notice>
          <Link href="/use-cases" className={cx(B.link, 'self-start')}>Back to register</Link>
        </PageBody>
      </>
    );
  }

  if (!uc) return null;

  const lifecyclePill = uc.lifecycle ? LIFECYCLE_PILL[uc.lifecycle] : undefined;
  const weeks = uc.weeks ?? [];
  const sparklineData = weeks.map(w => w.matchedMessages + w.sessionCount);
  // Why no new activity can arrive, when it can't.
  const notJudged = uc.status === 'archived' ? 'This use case is archived, so sessions are not judged against it.'
    : uc.judging === 'content_off' ? 'Content analysis is switched off (Admin → Use Cases), so sessions are not being judged. Only those that run this use case’s own skill count.'
      : uc.judging === 'no_claude' ? 'Claude is not connected (Admin → Access & Keys), so sessions are not being judged. Only those that run this use case’s own skill count.'
        : null;
  const evidence = uc.liveEvidence ?? (uc.activateResult as ActivateEvidence | null);

  return (
    <>
      <TopBar title={uc.title} subtitle="Use case detail" />
      <PageBody>
        <Toolbar
          left={
            <span className="flex flex-wrap items-center gap-2">
              <Link href="/use-cases" className="text-[#1F6F8B] hover:underline">Back to register</Link>
              <span className="text-[#D4D4D4]" aria-hidden="true">·</span>
              <Tag>{ORIGIN_LABEL[uc.origin]}</Tag>
              <Pill tone={uc.status === 'confirmed' ? 'good' : 'neutral'}>{STATUS_LABEL[uc.status]}</Pill>
              {lifecyclePill && <Pill tone={lifecyclePill.tone}>{lifecyclePill.label}</Pill>}
            </span>
          }
        >
          {uc.status === 'candidate' && (
            <button type="button" onClick={handleConfirmUseCase} disabled={confirming} className={B.primary}>
              {confirming ? 'Saving...' : 'Confirm use case'}
            </button>
          )}
          <button type="button" onClick={handleToggleArchive} disabled={archiving} className={B.secondary}>
            {archiving ? 'Saving...' : uc.status === 'archived' ? 'Un-archive' : 'Archive'}
          </button>
        </Toolbar>

        {error && <Notice tone="error">{error}</Notice>}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 items-start">
          <div className="flex flex-col gap-4 min-w-0">
            <Panel
              title="About"
              right={!editingAbout ? <button type="button" onClick={editAbout} className={B.link}>Edit</button> : undefined}
            >
              {editingAbout ? (
                <div className="flex flex-col gap-3">
                  <div>
                    <label htmlFor="uc-edit-title" className={labelCls}>Title</label>
                    <input id="uc-edit-title" value={title} onChange={e => setTitle(e.target.value)} className={inputCls} />
                  </div>
                  <div>
                    <label htmlFor="uc-edit-desc" className={labelCls}>Description</label>
                    <textarea id="uc-edit-desc" value={description} onChange={e => setDescription(e.target.value)} rows={4} className={inputCls} />
                    <p className="m-0 mt-1 text-[13px] text-[#8F8F8F]">What the work is about and what it produces: it is what sessions are judged against.</p>
                  </div>
                  <div>
                    <label htmlFor="uc-edit-depts" className={labelCls}>Departments</label>
                    <DepartmentPicker id="uc-edit-depts" value={departments} onChange={setDepartments} real={realDepartments} />
                  </div>
                  <fieldset className="m-0 p-0 border-0">
                    <legend className={labelCls}>Products</legend>
                    <ProductPicker value={surfaces} onChange={setSurfaces} connected={connected} />
                    <p className="m-0 mt-1 text-[13px] text-[#8F8F8F]">With none ticked, it applies to every product.</p>
                  </fieldset>
                  {uc.judging === 'on' && uc.status !== 'archived' && (
                    <p className="m-0 text-[13px] text-[#8A5300]">Saving re-reads the last 13 weeks of sessions, so the figures can change.</p>
                  )}
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={handleSaveAbout} disabled={savingAbout || !title.trim() || !description.trim()} className={B.primary}>
                      {savingAbout ? 'Saving...' : 'Save'}
                    </button>
                    <button type="button" onClick={() => setEditingAbout(false)} disabled={savingAbout} className={B.secondary}>Cancel</button>
                  </div>
                </div>
              ) : (
              <div className="flex flex-col gap-3">
                {uc.description ? (
                  <p className="m-0 text-[14px] leading-6 text-[#333333]">{uc.description}</p>
                ) : (
                  <Muted>No description.</Muted>
                )}
                {(uc.departments.length > 0 || uc.surfaces.length > 0) && (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {uc.departments.map(d => (
                      <span key={d} className="text-[13px] text-[#4D4D4D] bg-[#F2F2F2] rounded-[6px] px-1.5 py-0.5">{d}</span>
                    ))}
                    {uc.surfaces.map(s => <Tag key={s}>{labelForUseCaseSurface(s, connected)}</Tag>)}
                  </div>
                )}
                {uc.sourceExcerpt && (
                  <div className="pt-3 border-t border-[#F2F2F2]">
                    <SubHead>Source excerpt</SubHead>
                    <p className="m-0 text-[13px] text-[#666666] italic">&ldquo;{uc.sourceExcerpt}&rdquo;</p>
                  </div>
                )}
              </div>
              )}
            </Panel>

            <ImpactPanel impact={uc.impact} summary={uc.impactSummary} useCaseId={uc.id} canRegenerate={true} />

            <Panel title="Weekly activity" right={<Tag tone="measured">Measured</Tag>} flush={weeks.length > 0}>
              {weeks.length === 0 ? (
                <Muted>No tracked weeks yet. {notJudged ?? 'Tracking is automatic, and weekly activity appears once matching work is seen.'}</Muted>
              ) : (
                <>
                  <div className="px-4 pt-3 pb-2">
                    <Sparkline data={sparklineData} partialLast label="Weekly matched activity" />
                  </div>
                  <div className="overflow-x-auto border-t border-[#F2F2F2]">
                    <table className={T.table}>
                      <thead>
                        <tr className={T.headRow}>
                          <th scope="col" className={T.th}>Week commencing</th>
                          <th scope="col" className={T.thRight}>Users</th>
                          <th scope="col" className={T.thRight}>Sessions</th>
                          <th scope="col" className={T.thRight}>Messages</th>
                        </tr>
                      </thead>
                      <tbody>
                        {weeks.map(w => (
                          <tr key={w.weekStart} className={T.row}>
                            <td className={cx(T.tdMute, 'tabular-nums')}>{new Date(w.weekStart * 1000).toISOString().slice(0, 10)}</td>
                            <td className={T.tdRight}>{w.distinctUsers}</td>
                            <td className={T.tdRight}>{w.sessionCount}</td>
                            <td className={T.tdRight}>{w.matchedMessages}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </Panel>

            {uc.status === 'confirmed' && uc.skillDraft ? (
              <SkillDraftPanel
                key={uc.id}
                view={uc.skillDraft}
                useCaseId={uc.id}
                onChanged={v => setUc(prev => (prev ? { ...prev, skillDraft: v } : prev))}
              />
            ) : (
              <Panel title="Skill">
                <Muted>{uc.status === 'confirmed' ? LOAD_FAILED : uc.status === 'archived' ? 'This use case is archived.' : 'Confirm this use case first.'}</Muted>
              </Panel>
            )}

            {uc.spread !== undefined && (
              <SpreadPanel spread={uc.spread} archived={uc.status === 'archived'} />
            )}
          </div>

          <div className="flex flex-col gap-4 min-w-0">
            <Panel title="Ownership">
              <div className="flex flex-col gap-3">
                <div>
                  <label htmlFor="uc-owner" className={labelCls}>Owner</label>
                  <select
                    id="uc-owner"
                    value={uc.ownerUserId ?? ''}
                    onChange={e => handleOwnerChange(e.target.value)}
                    disabled={savingOwner}
                    className={inputCls}
                  >
                    <option value="">Unassigned</option>
                    {ownerOptions}
                  </select>
                </div>
                <div className="pt-3 border-t border-[#F2F2F2]">
                  <button
                    type="button"
                    onClick={handleToggleStrategic}
                    disabled={savingStrategic}
                    aria-pressed={uc.strategic === 1}
                    className={cx(B.secondary, uc.strategic === 1 && '!border-[#F5D9A8] !bg-[#FFFAF0] !text-[#8A5300]')}
                  >
                    <span aria-hidden="true" className={uc.strategic === 1 ? 'text-[#DC8A00]' : 'text-[#8F8F8F]'}>{uc.strategic === 1 ? '★' : '☆'}</span>
                    {savingStrategic ? 'Saving...' : uc.strategic === 1 ? 'Strategic bet' : 'Mark as strategic bet'}
                  </button>
                  <p className="m-0 mt-1.5 text-[13px] text-[#8F8F8F]">
                    Board-visible strategic bet: appears on the Use Case Governance rollup once the use case is confirmed.
                  </p>
                </div>
              </div>
            </Panel>

            <Panel
              title="Activity"
              subtitle="Sessions judged to be this work, last 30 days"
              right={<Tag tone="judged" title="Claude reads each finished session and judges which use cases it is doing">AI-judged</Tag>}
              flush
            >
              <div className="p-4 flex flex-col gap-3">
                {evidence && evidence.seen && (() => {
                  const activateEvidenceLine = buildActivateEvidenceLine(evidence);
                  return (
                    <Notice
                      tone="success"
                      title={
                        <>
                          Seen: {evidence.distinctUsers} user{evidence.distinctUsers === 1 ? '' : 's'} · {evidence.sessionCount} session{evidence.sessionCount === 1 ? '' : 's'}
                          {evidence.typicalTier != null && <> · {tierDepthLabel(evidence.typicalTier)}</>}
                        </>
                      }
                    >
                      {activateEvidenceLine && <span className="block mt-1 text-[13px]">{activateEvidenceLine}</span>}
                      {evidence.signals.length > 0 && (
                        <span className="block mt-1 text-[13px]">Matched by: {humaniseMatchedSignals(evidence.signals)}</span>
                      )}
                    </Notice>
                  );
                })()}

                {evidence && !evidence.seen && (
                  <Notice tone="warn" title="Not seen yet.">
                    <span className="block mt-1 text-[13px]">
                      No session in the last {evidence.windowDays} days was judged to be this work. {notJudged ?? 'Finished sessions are read every hour, and a newly confirmed use case is checked against the last 13 weeks, so this fills in on its own.'}
                    </span>
                  </Notice>
                )}

                {!evidence && <Muted>Not measured yet.</Muted>}
              </div>
              <PanelFoot>{notJudged ?? 'Claude reads each finished session and judges which use cases it is doing. The tools used and the phrases below inform that judgement; on their own they do not count, but a session that runs this use case’s own downloaded skill does.'}</PanelFoot>
            </Panel>

            <Panel
              id="matching-rule-card"
              title="Clues"
              subtitle="Phrases people use for this work, and the skills and connectors it involves"
              right={!editingRule ? (
                <button type="button" onClick={editRule} className={B.link}>Edit</button>
              ) : undefined}
            >
              {!editingRule ? (
                <div className="flex flex-col gap-2.5">
                  <RuleRow label="Phrases" values={uc.keywords} />
                  <RuleRow label="Skills" values={uc.skills} />
                  <RuleRow label="Connectors" values={uc.connectors} />
                  {uc.taskTypes.length > 0 && <RuleRow label="Task types" values={uc.taskTypes} />}
                  {!uc.description?.trim() && (
                    <p className="m-0 text-[13px] text-[#B54708]">Add a description of the work under About: it is what sessions are judged against.</p>
                  )}
                  <p className="m-0 text-[13px] text-[#8F8F8F]">Optional. The phrases help recognise the work; a session does not count just because one appears. Skills and connectors are for the record, except a skill downloaded from this page: running it counts.</p>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  <div>
                    <label htmlFor="uc-rule-keywords" className={labelCls}>Phrases people use for this work</label>
                    <input id="uc-rule-keywords" value={keywords} onChange={e => setKeywords(e.target.value)} className={inputCls} placeholder="contract, NDA" />
                  </div>
                  <div>
                    <label htmlFor="uc-rule-skills" className={labelCls}>Skills</label>
                    <input id="uc-rule-skills" value={skills} onChange={e => setSkills(e.target.value)} className={inputCls} placeholder="contract-review" />
                  </div>
                  <div>
                    <label htmlFor="uc-rule-connectors" className={labelCls}>Connectors</label>
                    <input id="uc-rule-connectors" value={connectors} onChange={e => setConnectors(e.target.value)} className={inputCls} placeholder="docusign" />
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={handleSaveRule} disabled={savingRule} className={B.primary}>
                      {savingRule ? 'Saving...' : 'Save clues'}
                    </button>
                    <button type="button" onClick={() => setEditingRule(false)} className={B.secondary}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </Panel>

            {/* Always shown: an empty field says Not set. */}
            {(
              <Panel
                title="Canvas"
                right={!editingCanvas ? (
                  <button type="button" onClick={editCanvas} className={B.link}>Edit</button>
                ) : undefined}
              >
                {!editingCanvas ? (
                  <div className="flex flex-col gap-3">
                    <CanvasRow label="Pain point" value={uc.painPoint} />
                    <CanvasRow label="Value hypothesis" value={uc.valueHypothesis} />
                    <CanvasRow label="Baseline today" value={uc.baselineNote} />
                    <CanvasRow label="Measure of success" value={uc.kpiNote} />
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <div>
                      <label htmlFor="uc-canvas-pain" className={labelCls}>Pain point</label>
                      <input id="uc-canvas-pain" value={painPoint} onChange={e => setPainPoint(e.target.value)} className={inputCls} placeholder="What's the pain point?" />
                    </div>
                    <div>
                      <label htmlFor="uc-canvas-value" className={labelCls}>Value hypothesis</label>
                      <input id="uc-canvas-value" value={valueHypothesis} onChange={e => setValueHypothesis(e.target.value)} className={inputCls} placeholder="What's it worth if transformed?" />
                    </div>
                    <div>
                      <label htmlFor="uc-canvas-baseline" className={labelCls}>Baseline today</label>
                      <input id="uc-canvas-baseline" value={baselineNote} onChange={e => setBaselineNote(e.target.value)} className={inputCls} placeholder="e.g. hours per pack, done by hand" />
                    </div>
                    <div>
                      <label htmlFor="uc-canvas-kpi" className={labelCls}>Measure of success</label>
                      <input id="uc-canvas-kpi" value={kpiNote} onChange={e => setKpiNote(e.target.value)} className={inputCls} placeholder="How will you know it worked?" />
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={handleSaveCanvas} disabled={savingCanvas} className={B.primary}>
                        {savingCanvas ? 'Saving...' : 'Save canvas'}
                      </button>
                      <button type="button" onClick={() => setEditingCanvas(false)} className={B.secondary}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </Panel>
            )}
          </div>
        </div>
      </PageBody>
    </>
  );
}

function CanvasRow({ label, value }: { label: string; value: string | null }) {
  return (
    <div>
      <p className="m-0 mb-0.5 text-[13px] font-medium text-[#666666]">{label}</p>
      <p className={value ? 'm-0 text-[14px] text-[#333333]' : 'm-0 text-[14px] text-[#B3B3B3]'}>{value || 'Not set'}</p>
    </div>
  );
}

function RuleRow({ label, values }: { label: string; values: string[] }) {
  if (values.length === 0) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-[#8F8F8F] w-20 shrink-0">{label}</span>
        <span className="text-[13px] text-[#B3B3B3]">none</span>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2">
      <span className="text-[13px] text-[#8F8F8F] w-20 shrink-0 pt-0.5">{label}</span>
      <div className="flex items-center gap-1 flex-wrap min-w-0">
        {values.map(v => <Tag key={v}>{v}</Tag>)}
      </div>
    </div>
  );
}
