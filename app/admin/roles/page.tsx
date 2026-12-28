// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Admin → Roles: edit what each role can open, add roles, and give
// departments a role (lib/auth/roles.ts, lib/auth/nav-catalogue.ts).

import { useCallback, useEffect, useMemo, useState } from 'react';
import TopBar from '@/components/layout/TopBar';
import LoadingSpinner from '@/components/shared/LoadingSpinner';
import { useToast } from '@/components/shared/ToastProvider';
import { PageBody, Panel, B, T, Tag, Muted, Notice, cx } from '@/components/precision/ui';
import { Field } from '@/components/admin/precision-admin';
import { departmentRoleQuestion, type RoleChange } from '@/lib/auth/role-changes';
import { BASE_ROLE_NAMES, NAV_PAGES, PROMPT_TEXT, addedPageNote, baseReaches, promptTextNote, type BaseRole } from '@/lib/auth/nav-catalogue';

interface Role {
  key: string;
  name: string;
  base: BaseRole;
  builtIn: boolean;
  off: string[];
  extra: string[];
  people: number;
  departments: string[];
}

interface RolesData {
  roles: Role[];
  departments: string[];
  departmentRoles: Record<string, string>;
}

const STARTING_ROLES: BaseRole[] = ['manager', 'viewer', 'pulse', 'cowork', 'code'];

export default function RolesAdminPage() {
  const { showToast } = useToast();
  const [data, setData] = useState<RolesData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draftOff, setDraftOff] = useState<string[]>([]);
  const [draftExtra, setDraftExtra] = useState<string[]>([]);
  const [draftName, setDraftName] = useState('');
  const [saving, setSaving] = useState(false);
  const [newName, setNewName] = useState('');
  const [newBase, setNewBase] = useState<BaseRole>('manager');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const r = await fetch('/api/admin/roles');
    if (!r.ok) { setError("Couldn't load the roles. Try again."); return null; }
    const d: RolesData = await r.json();
    setData(d);
    return d;
  }, []);

  useEffect(() => { load().finally(() => setLoading(false)); }, [load]);

  const startEdit = (role: Role) => {
    setEditing(role.key);
    setDraftOff(role.off);
    setDraftExtra(role.extra ?? []);
    setDraftName(role.name);
  };

  const save = async (role: Role) => {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/roles', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: role.key, off: draftOff, extra: draftExtra, ...(role.builtIn ? {} : { name: draftName }) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(d.message || 'Could not save the role.', 'error'); return; }
      showToast(`${role.builtIn ? role.name : draftName} saved`, 'success');
      setEditing(null);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const remove = async (role: Role) => {
    const back = BASE_ROLE_NAMES[role.base];
    if (!window.confirm(`Delete "${role.name}"? People given this role go back to ${back}.${role.departments.length > 0 ? ` ${role.departments.join(', ')} will have no role, so people who follow ${role.departments.length === 1 ? 'that department' : 'those departments'} go back to their own starting role, usually ${BASE_ROLE_NAMES.pulse}.` : ''}`)) return;
    const res = await fetch(`/api/admin/roles?key=${encodeURIComponent(role.key)}`, { method: 'DELETE' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(d.message || 'Could not delete the role.', 'error'); return; }
    showToast(`${role.name} deleted`, 'success');
    if (editing === role.key) setEditing(null);
    await load();
  };

  const create = async () => {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    try {
      const res = await fetch('/api/admin/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, base: newBase }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { showToast(d.message || 'Could not add the role.', 'error'); return; }
      showToast(`${name} added`, 'success');
      setNewName('');
      const fresh = await load();
      const added = fresh?.roles.find(r => r.key === d.role?.key);
      if (added) startEdit(added);
    } finally {
      setCreating(false);
    }
  };

  const setDepartmentRole = async (department: string, roleKey: string) => {
    // Who it would change is asked of the server, so the question carries the real number.
    const ask = await fetch(`/api/admin/roles/departments?${new URLSearchParams({ department, roleKey })}`).catch(() => null);
    const impact: { changes?: RoleChange[]; unconfirmed?: number; message?: string } = await ask?.json().catch(() => ({})) ?? {};
    if (!ask?.ok || !impact.changes) { showToast(impact.message || 'Could not check whose role would change. Nothing has been changed.', 'error'); return; }
    const roleName = roleKey ? data?.roles.find(r => r.key === roleKey)?.name ?? roleKey : null;
    if (!window.confirm(departmentRoleQuestion({ department, roleName, changes: impact.changes, unconfirmed: impact.unconfirmed ?? 0 }))) return;
    const res = await fetch('/api/admin/roles/departments', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ department, roleKey: roleKey || null }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { showToast(d.message || 'Could not save the department role.', 'error'); return; }
    showToast(`${department} saved`, 'success');
    await load();
  };

  const assignable = useMemo(() => (data?.roles ?? []).filter(r => r.base !== 'admin'), [data]);

  if (loading) return (<><TopBar title="Roles" /><LoadingSpinner /></>);
  if (error || !data) return (
    <><TopBar title="Roles" /><PageBody><Notice tone="error">{error ?? "Couldn't load the roles."}</Notice></PageBody></>
  );

  return (
    <>
      <TopBar title="Roles" subtitle="What each role can open" />
      <PageBody className="max-w-[1000px]">
        <Panel title="Roles" flush>
          <ul className="m-0 p-0 list-none">
            {data.roles.map(role => (
              <li key={role.key} className="border-t border-[#F2F2F2] first:border-t-0">
                <div className="flex items-center gap-3 flex-wrap px-4 py-2.5">
                  <div className="flex-1 min-w-0 flex items-center gap-2 flex-wrap">
                    <span className="text-[14px] font-medium text-[#0A0A0A]">{role.name}</span>
                    {!role.builtIn && <Tag>From {BASE_ROLE_NAMES[role.base]}</Tag>}
                    <span className="text-[13px] text-[#8F8F8F] tabular-nums">
                      {role.people} {role.people === 1 ? 'person' : 'people'}
                      {role.departments.length > 0 ? ` · ${role.departments.join(', ')}` : ''}
                    </span>
                  </div>
                  {role.base === 'admin' ? (
                    <Muted>Every page</Muted>
                  ) : (
                    <div className="flex items-center gap-2">
                      {(role.off.length > 0 || (role.extra ?? []).length > 0) && (
                        <span className="text-[13px] text-[#8F8F8F]">
                          {[role.off.length > 0 ? `${role.off.length} off` : '', (role.extra ?? []).length > 0 ? `${role.extra.length} added` : ''].filter(Boolean).join(' · ')}
                        </span>
                      )}
                      <button type="button" className={B.secondary} onClick={() => (editing === role.key ? setEditing(null) : startEdit(role))}>
                        {editing === role.key ? 'Close' : 'Edit'}
                      </button>
                      {!role.builtIn && <button type="button" className={B.danger} onClick={() => remove(role)}>Delete</button>}
                    </div>
                  )}
                </div>
                {editing === role.key && (
                  <RoleEditor
                    role={role}
                    off={draftOff}
                    onOff={setDraftOff}
                    extra={draftExtra}
                    onExtra={setDraftExtra}
                    name={draftName}
                    onName={setDraftName}
                    saving={saving}
                    onSave={() => save(role)}
                    onCancel={() => setEditing(null)}
                  />
                )}
              </li>
            ))}
          </ul>
          <div className="px-4 py-3.5 border-t border-[#EAEAEA] flex flex-col md:flex-row gap-3 md:items-end">
            <Field label="New role" className="flex-1">
              <input type="text" value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. Team lead" maxLength={60} className={cx(B.input, 'w-full')} />
            </Field>
            <Field label="Starts from" className="md:w-56">
              <select value={newBase} onChange={e => setNewBase(e.target.value as BaseRole)} className={cx(B.select, 'w-full text-[14px]')}>
                {STARTING_ROLES.map(b => <option key={b} value={b}>{BASE_ROLE_NAMES[b]}</option>)}
              </select>
            </Field>
            <button type="button" className={B.primary} disabled={creating || !newName.trim()} onClick={create}>
              {creating ? 'Adding…' : 'Add role'}
            </button>
          </div>
        </Panel>

        <Panel title="Department roles" subtitle="People who follow their department get its role, once their department is confirmed on Admin → Access & Keys." flush>
          {data.departments.length === 0 ? (
            <div className="px-4 py-3"><Muted>No departments yet.</Muted></div>
          ) : (
            <table className={T.table}>
              <thead>
                <tr className={T.headRow}><th className={T.th}>Department</th><th className={T.th}>Role</th></tr>
              </thead>
              <tbody>
                {data.departments.map(dept => (
                  <tr key={dept} className={T.row}>
                    <td className={T.td}>{dept}</td>
                    <td className={T.td}>
                      <select
                        aria-label={`Role for ${dept}`}
                        value={data.departmentRoles[dept] ?? ''}
                        onChange={e => setDepartmentRole(dept, e.target.value)}
                        className={cx(B.select, 'min-w-[200px]')}
                      >
                        <option value="">No department role</option>
                        {assignable.map(r => <option key={r.key} value={r.key}>{r.name}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </PageBody>
    </>
  );
}

function RoleEditor({ role, off, onOff, extra, onExtra, name, onName, saving, onSave, onCancel }: {
  role: Role;
  off: string[];
  onOff: (off: string[]) => void;
  extra: string[];
  onExtra: (extra: string[]) => void;
  name: string;
  onName: (n: string) => void;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  // Every page, for every role. A page of the starting role's own is switched
  // off; any other page is added.
  const pages = NAV_PAGES;
  const groups = [...new Set(pages.map(p => p.group))];
  const isOnFor = (key: string) => (baseReaches(role.base, key) ? !off.includes(key) : extra.includes(key));
  const toggle = (key: string, isOn: boolean) => {
    if (baseReaches(role.base, key)) onOff(isOn ? [...off, key] : off.filter(k => k !== key));
    else onExtra(isOn ? extra.filter(k => k !== key) : [...extra, key]);
  };

  return (
    <div className="px-4 pb-4 pt-1 flex flex-col gap-3.5 bg-[#FAFAFA] border-t border-[#F2F2F2]">
      {!role.builtIn && (
        <Field label="Name" className="max-w-[360px] pt-2">
          <input type="text" value={name} onChange={e => onName(e.target.value)} maxLength={60} className={cx(B.input, 'w-full')} />
        </Field>
      )}
      <div className="grid gap-x-8 gap-y-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 pt-2">
        {groups.map(g => (
          <fieldset key={g} className="m-0 p-0 border-0 flex flex-col gap-1.5">
            <legend className="text-[13px] font-medium text-[#666666] mb-1">{g}</legend>
            {pages.filter(p => p.group === g).map(p => {
              const isOn = isOnFor(p.key);
              const note = !isOn ? null : p.key === PROMPT_TEXT
                ? promptTextNote(role.base, pages.filter(x => isOnFor(x.key)).map(x => x.key))
                : addedPageNote(role.base, p.key);
              return (
                <label key={p.key} className="flex items-start gap-2 text-[14px] text-[#0A0A0A] cursor-pointer">
                  <input type="checkbox" checked={isOn} onChange={() => toggle(p.key, isOn)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#0A0A0A]" />
                  <span>
                    {p.label}
                    {note && <span className="block text-[13px] text-[#B54708] leading-5">{note}</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className={B.primary} disabled={saving || (!role.builtIn && !name.trim())} onClick={onSave}>
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button type="button" className={B.secondary} disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}
