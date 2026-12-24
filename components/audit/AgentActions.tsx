// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The Audit Log's Agent actions tab (GET /api/audit/agent-actions): when something goes wrong, which
// AI agent ran which command, on which machine, and why. Starts from when it happened; each session
// opens to its steps in order, each under the prompt that led to it.

import { Fragment, useCallback, useEffect, useState } from 'react';
import { B, Notice, Panel, PanelFoot, Pill, T, cx } from '@/components/precision/ui';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { isShellTool, toolWords } from '@/lib/agent-actions/describe';
import type { ActionSession, ActionStep } from '@/lib/agent-actions/search';

interface Result { recording: boolean; textWithheld?: boolean; sessions: ActionSession[]; truncated: boolean }

/** A datetime-local value in the viewer's own time. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const time = (s: number) => new Date(s * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dayTime = (s: number) => new Date(s * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function outcome(st: ActionStep): { label: string; tone: 'good' | 'warn' | 'bad'; by: string | null } {
  const d = st.decidedBy ?? '';
  if (st.outcome === 'refused') {
    return { label: 'Not run', tone: 'warn', by: d.startsWith('user') ? 'The person stopped it' : d === 'config' || d === 'hook' ? 'A rule blocked it' : null };
  }
  const by = d.startsWith('user') ? 'The person allowed it' : d === 'config' ? 'Allowed by a rule' : d === 'hook' ? 'Allowed by a hook' : null;
  if (st.outcome === 'started') return { label: 'No result yet', tone: 'warn', by };
  return st.outcome === 'failed' ? { label: 'Failed', tone: 'bad', by } : { label: 'Ran', tone: 'good', by };
}

const HIDDEN_WORDS: Record<string, string> = {
  secret: 'a password or key', generic_secret: 'a password or key', api_key: 'a password or key', aws_key: 'a password or key', github_token: 'a password or key',
  jwt_token: 'a password or key', private_key: 'a password or key', connection_string: 'a connection string', email: 'an email address',
  uk_phone: 'a phone number', us_phone: 'a phone number', br_phone: 'a phone number', credit_card: 'a card number',
};
function hiddenWords(hidden: string): string {
  const words = [...new Set(hidden.split(',').map(t => HIDDEN_WORDS[t] ?? 'personal data'))];
  return `Hidden: ${words.join(', ')}`;
}

export default function AgentActions({ isAdmin }: { isAdmin: boolean }) {
  const [from, setFrom] = useState(() => localInput(new Date(Date.now() - 7 * 86_400_000)));
  const [to, setTo] = useState(() => localInput(new Date()));
  const [person, setPerson] = useState('');
  const [machine, setMachine] = useState('');
  const [command, setCommand] = useState('');
  const [tool, setTool] = useState('');
  const [problems, setProblems] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const search = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const q = new URLSearchParams({ from: String(Math.floor(new Date(from).getTime() / 1000)), to: String(Math.ceil(new Date(to).getTime() / 1000) + 59) });
      if (person.trim()) q.set('person', person.trim());
      if (machine.trim()) q.set('machine', machine.trim());
      if (command.trim()) q.set('command', command.trim());
      if (tool) q.set('tool', tool);
      if (problems) q.set('problems', '1');
      const r = await fetch(`/api/audit/agent-actions?${q}`);
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.message ?? d.error ?? 'The search failed. Try again.');
      setResult(d);
      setOpen(d.sessions?.length === 1 ? { [d.sessions[0].key]: true } : {});
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [from, to, person, machine, command, tool, problems]);

  // The last seven days, once, on opening the tab; after that only on Search.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void search(); }, []);

  const label = 'text-[13px] font-medium text-[#0A0A0A]';
  const box = 'h-9'; // one height, so the labels line up
  const steps = result?.sessions.reduce((n, s) => n + s.steps.length, 0) ?? 0;
  return (
    <>
      {result?.textWithheld && (
        <Notice tone="info">Commands, reasons and prompts are not shown for your role.</Notice>
      )}
      {result && !result.recording && (
        <Notice tone="info" title="Recording is switched off.">
          Nothing new is being added here.{' '}
          {isAdmin ? <>Turn on <b>Record what AI agents do</b> under <a href="/admin/ingestion" className={B.link}>Admin → Ingestion</a>.</> : 'An administrator can turn it on.'}
        </Notice>
      )}
      <Panel title="What did AI agents do?" subtitle="Start with when it happened. Everything else is optional.">
        <form onSubmit={e => { e.preventDefault(); void search(); }} className="flex flex-wrap gap-3 items-end">
          <label className="flex flex-col gap-1"><span className={label}>From</span>
            <input type="datetime-local" value={from} onChange={e => setFrom(e.target.value)} className={cx(B.input, box)} /></label>
          <label className="flex flex-col gap-1"><span className={label}>To</span>
            <input type="datetime-local" value={to} onChange={e => setTo(e.target.value)} className={cx(B.input, box)} /></label>
          <label className="flex flex-col gap-1 flex-1 min-w-[150px]"><span className={label}>Person</span>
            <input value={person} onChange={e => setPerson(e.target.value)} placeholder="Name or email" maxLength={200} className={cx(B.input, box, 'w-full')} /></label>
          <label className="flex flex-col gap-1 flex-1 min-w-[150px]"><span className={label}>Machine or server</span>
            <input value={machine} onChange={e => setMachine(e.target.value)} placeholder="e.g. 10.0.1.5" maxLength={200} className={cx(B.input, box, 'w-full')} /></label>
          {!result?.textWithheld && <label className="flex flex-col gap-1 flex-1 min-w-[150px]"><span className={label}>Command contains</span>
            <input value={command} onChange={e => setCommand(e.target.value)} placeholder="e.g. DROP, kubectl" maxLength={200} className={cx(B.input, box, 'w-full')} /></label>}
          <label className="flex flex-col gap-1"><span className={label}>AI</span>
            <select value={tool} onChange={e => setTool(e.target.value)} className={cx(B.select, box)}>
              <option value="">All</option><option value="claude_code">Claude Code</option><option value="claude_cowork">Claude Cowork</option><option value="codex">Codex</option>
            </select></label>
          <label className="flex items-center gap-1.5 text-[13px] text-[#4D4D4D] pb-2">
            <input type="checkbox" checked={problems} onChange={e => setProblems(e.target.checked)} className="accent-[#1F6F8B]" /> Failed or not run only</label>
          <button type="submit" disabled={busy} className={B.primary}>{busy ? 'Searching…' : 'Search'}</button>
        </form>
      </Panel>

      {error && <Notice tone="error" title="The search didn’t work.">{error}</Notice>}
      {busy && !result && <LoadingSpinner />}

      {result && (
        <Panel title="Sessions" subtitle={steps ? `${steps.toLocaleString('en-GB')} ${steps === 1 ? 'action' : 'actions'} in ${result.sessions.length.toLocaleString('en-GB')} ${result.sessions.length === 1 ? 'session' : 'sessions'}, newest first` : undefined} flush>
          {result.sessions.length === 0
            ? <p className="m-0 px-3 py-4 text-[14px] text-[#666666]">Nothing matches. Try a longer time or clear a box.</p>
            : (
              <table className={T.table}>
                <thead>
                  <tr className={T.headRow}>
                    <th className={T.th}>Person</th><th className={T.th}>AI</th><th className={T.th}>Machine</th><th className={T.th}>When</th><th className={T.thRight}>Actions</th><th className={T.th}><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody>
                  {result.sessions.map(s => (
                    <Fragment key={s.key}>
                      <tr className={cx(T.row, 'cursor-pointer')} onClick={() => setOpen(o => ({ ...o, [s.key]: !o[s.key] }))}>
                        <td className={T.td}><span className="font-medium text-[#0A0A0A]">{s.person}</span>{s.department && <span className="text-[#8F8F8F]"> · {s.department}</span>}</td>
                        <td className={T.td}>{s.tool}</td>
                        <td className={T.td}>{s.machineName ?? s.machineId ?? <span className="text-[#8F8F8F]">Not sent</span>}</td>
                        <td className={cx(T.td, 'whitespace-nowrap tabular-nums')}>{dayTime(s.firstAt)}</td>
                        <td className={T.tdRight}>{s.steps.length.toLocaleString('en-GB')}</td>
                        <td className={T.tdRight}><button type="button" className={B.link} aria-expanded={!!open[s.key]}>{open[s.key] ? 'Close' : 'Open'}</button></td>
                      </tr>
                      {open[s.key] && <tr><td colSpan={6} className="bg-[#FAFAFA] px-3 py-3"><Steps s={s} /></td></tr>}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            )}
          <PanelFoot>
            {result.truncated ? 'Showing the latest 1,000 actions. Shorten the time or fill in a box to see the rest. ' : ''}
            Commands are kept as they were run, with the passwords, keys and personal data that are recognised hidden. Treat them like prompts.
          </PanelFoot>
        </Panel>
      )}
    </>
  );
}

function Steps({ s }: { s: ActionSession }) {
  return (
    <div className="flex flex-col">
      {s.steps.map((st, i) => {
        const o = outcome(st);
        const newPrompt = st.prompt && st.prompt !== s.steps[i - 1]?.prompt;
        return (
          <Fragment key={st.id}>
            {newPrompt && (
              <p className={cx('m-0 mb-1 text-[13px] text-[#333333] break-words', i > 0 && 'mt-3')}><span className="font-semibold">{s.person} asked:</span> {st.prompt}</p>
            )}
            <div className="grid grid-cols-[64px_minmax(0,150px)_minmax(0,1fr)_150px] gap-3 py-2 border-t border-[#EAEAEA] text-[13px] items-start">
              <span className="text-[#8F8F8F] tabular-nums">{time(st.at)}</span>
              <span className="text-[#0A0A0A]">{toolWords(st.tool, st.connector)}{st.helper && <span className="block text-[12px] text-[#8F8F8F]">by a helper agent{st.helper !== 'helper agent' ? `: ${st.helper}` : ''}</span>}</span>
              <div className="min-w-0">
                {st.command
                  ? <code className="block whitespace-pre-wrap break-words font-mono text-[12px] bg-white border border-[#EAEAEA] rounded-[6px] px-2 py-1 text-[#0A0A0A]">{st.command}</code>
                  : <span className="text-[#8F8F8F]">{st.connector ? st.tool : isShellTool(st.tool) ? 'The command was not sent' : 'No detail sent'}</span>}
                {st.reason && <p className="m-0 mt-1 text-[#666666]">{s.tool === 'Codex' ? 'Codex' : 'Claude'} said: {st.reason}</p>}
                {st.hidden && <p className="m-0 mt-1 text-[12px] text-[#B54708]">{hiddenWords(st.hidden)}</p>}
              </div>
              <span><Pill tone={o.tone}>{o.label}</Pill>{o.by && <span className="block mt-0.5 text-[12px] text-[#8F8F8F]">{o.by}</span>}</span>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
