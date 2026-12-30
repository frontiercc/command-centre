// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Sign-in accounts: add, role, department, linked person, single sign-on, password, MFA reset and delete.
import { useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/shared/ToastProvider';
import { MIN_PASSWORD_LENGTH, PASSWORD_TOO_SHORT } from '@/lib/auth/password-policy';
import { Panel, Tag, Muted, T, B, cx } from '@/components/precision/ui';
import { sortByLabel, sortLabels } from '@/lib/ui/alphabetical';
import PersonSelect from '@/components/shared/PersonSelect';
import { confirmDepartmentsQuestion, countRoleChanges, departmentRoleNote, roleInDepartment, type DepartmentRoleLookup } from '@/lib/auth/role-changes';
import { tidyDepartment } from '@/lib/directory/department-rules';
import { asksForDepartment, departmentAccessNote, newUserDepartmentHint, otherAccountsNotes, savedSpelling } from '@/lib/auth/department-access';
import { CHECKBOX, ROW_LINK, FormField, Modal, RoleOptions, RolePill, Switch, roleChoiceLabel, type CustomRole, relativeTime, type AdminUser, type AgentRow } from './parts';

export default function UsersPanel({ initialUsers, agents, currentUserId, departments }: {
  initialUsers: AdminUser[];
  agents: AgentRow[];
  currentUserId: string | null;
  /** Departments on monitored users. */
  departments: string[];
}) {
  const people = useMemo(() => sortByLabel(agents.map(a => ({ id: a.id, label: a.display_name ?? a.id })), p => p.label), [agents]);
  const [adminUsers, setAdminUsers] = useState<AdminUser[]>(initialUsers);
  const [linkingAgentFor, setLinkingAgentFor] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newEmail, setNewEmail] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<string>('admin');
  // Roles added on Admin → Roles, for the role pickers.
  const [customRoles, setCustomRoles] = useState<CustomRole[]>([]);
  /** Every role, and the departments that have one; null until loaded. */
  const [roleLookup, setRoleLookup] = useState<DepartmentRoleLookup | null>(null);
  useEffect(() => {
    fetch('/api/admin/roles')
      .then(r => (r.ok ? r.json() : null))
      .then((d: { roles?: Array<DepartmentRoleLookup['roles'][number] & { builtIn: boolean }>; departmentRoles?: Record<string, string> } | null) => {
        if (!d?.roles) return;
        setCustomRoles(d.roles.filter(r => !r.builtIn).map(r => ({ key: r.key, name: r.name, base: r.base })));
        setRoleLookup({ roles: d.roles, departmentRoles: d.departmentRoles ?? {} });
      })
      .catch(() => {});
  }, []);
  const [newDepartment, setNewDepartment] = useState('');
  const [creatingUser, setCreatingUser] = useState(false);

  // The suggestion list must be the UNION of departments on monitored users
  // and those already assigned to login accounts. Sourcing it from /api/users
  // alone left the picker empty on any instance where departments had only
  // ever been set on accounts — which is every instance that hasn't had
  // department data pushed onto its monitored users. Same union rule the rest
  // of the platform uses (users.department ∪ admin_users.department).
  const allDepartments = useMemo(
    () => sortLabels([
      ...new Set([
        ...departments,
        ...adminUsers.map(u => u.department).filter((d): d is string => Boolean(d)),
      ]),
    ]),
    [departments, adminUsers],
  );

  // --- Set department modal state ---
  const [settingDeptFor, setSettingDeptFor] = useState<string | null>(null);
  const [newDeptValue, setNewDeptValue] = useState('');
  /** True when the picker is in "add a new department" mode and newDeptValue
   *  is being typed rather than chosen. */
  const [deptAddingNew, setDeptAddingNew] = useState(false);

  // --- Change password state ---
  const [changingPasswordFor, setChangingPasswordFor] = useState<string | null>(null);
  const [newPw, setNewPw] = useState('');
  const [confirmPw, setConfirmPw] = useState('');
  const [savingPw, setSavingPw] = useState(false);

  // --- Admin MFA reset state ---
  const [resettingMfaFor, setResettingMfaFor] = useState<string | null>(null);

  // --- Accounts bulk SSO selection ---
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [bulkEnablingSso, setBulkEnablingSso] = useState(false);

  const { showToast } = useToast();

  const handleChangeRole = async (user: AdminUser, newRole: string) => {
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: newRole }),
      });
      if (res.ok) {
        // The starting role stored can differ from the choice (an added role, following the
        // department), so take the account as saved.
        const saved: { user?: AdminUser } = await res.json().catch(() => ({}));
        const fresh = saved.user;
        if (fresh) setAdminUsers(prev => prev.map(u => (u.id === user.id ? { ...u, role: fresh.role, roleChoice: fresh.roleChoice, roleName: fresh.roleName } : u)));
        showToast(`Role updated to ${roleChoiceLabel(newRole, customRoles)}`, 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to update role', 'error');
      }
    } catch {
      showToast('Failed to update role', 'error');
    }
  };

  const handleDeleteUser = async (user: AdminUser) => {
    if (!window.confirm(`Delete the sign-in account ${user.email}? They can no longer sign in. Any activity recorded about them stays. This cannot be undone.`)) return;
    try {
      const res = await fetch(`/api/admin/users/${user.id}`, { method: 'DELETE' });
      if (res.ok) {
        setAdminUsers(prev => prev.filter(u => u.id !== user.id));
        showToast('User deleted', 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to delete user', 'error');
      }
    } catch {
      showToast('Failed to delete user', 'error');
    }
  };

  const handleCreateUser = async () => {
    if (!newEmail || !newPassword) {
      showToast('Email and password are required', 'error');
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      showToast(PASSWORD_TOO_SHORT, 'error');
      return;
    }
    setCreatingUser(true);
    try {
      const res = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: newEmail,
          password: newPassword,
          displayName: newDisplayName || undefined,
          role: newRole,
          department: asksForDepartment(newRole, roleLookup) ? (newDepartment || null) : null,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setAdminUsers(prev => [...prev, data.user]);
        setShowAddForm(false);
        setNewEmail('');
        setNewDisplayName('');
        setNewPassword('');
        setNewRole('admin');
        setNewDepartment('');
        showToast(savedSpelling(newDepartment, data.user.department) ?? 'User created', 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to create user', 'error');
      }
    } catch {
      showToast('Failed to create user', 'error');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleSetDepartment = async (userId: string) => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ department: newDeptValue || null }),
      });
      if (res.ok) {
        const data = await res.json();
        // Their other accounts change with it.
        const saved = new Map<string, AdminUser>([data.user, ...(data.others ?? [])].map((u: AdminUser) => [u.id, u]));
        setAdminUsers(prev => prev.map(u => {
          const now = saved.get(u.id);
          return now ? { ...u, department: now.department, departmentUnconfirmed: now.departmentUnconfirmed, roleName: now.roleName, linkedCoworkUserId: now.linkedCoworkUserId } : u;
        }));
        setSettingDeptFor(null);
        setNewDeptValue('');
        setDeptAddingNew(false);
        showToast(savedSpelling(newDeptValue, data.user.department) ?? (data.user.department ? `Department set to "${data.user.department}"` : 'Department removed'), 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to update department', 'error');
      }
    } catch {
      showToast('Failed to update department', 'error');
    }
  };

  /** Confirms departments that only the people's own computers have sent. */
  const handleConfirmDepartments = async (ids: string[]) => {
    const chosen = adminUsers.filter(u => ids.includes(u.id));
    if (ids.length === 1) {
      // Asked only when their role changes with it, or might.
      const [u] = chosen;
      const changes = !roleLookup || (roleInDepartment(u, u.department ?? '', roleLookup) ?? u.roleName) !== u.roleName;
      const note = changes ? departmentRoleNote(u, u.department ?? '', roleLookup) : null;
      if (note && !window.confirm(`Confirm ${u.department} for ${u.email}?\n\n${note}`)) return;
    } else {
      const pairs = chosen.map(u => {
        const from = u.roleName ?? '';
        return { from, to: roleLookup ? roleInDepartment(u, u.department ?? '', roleLookup) ?? from : from };
      });
      const question = roleLookup ? confirmDepartmentsQuestion(ids.length, countRoleChanges(pairs))
        : `Confirm the departments of ${ids.length} people?\n\nAnyone who follows their department also gets its role.`;
      if (!window.confirm(question)) return;
    }
    try {
      let done = 0;
      for (const id of ids) {
        const res = await fetch(`/api/admin/users/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmDepartment: true }),
        });
        if (!res.ok) continue;
        done++;
        const { user } = await res.json();
        // Their role can change with it.
        setAdminUsers(prev => prev.map(u => u.id === id ? { ...u, departmentUnconfirmed: user.departmentUnconfirmed, role: user.role, roleChoice: user.roleChoice, roleName: user.roleName } : u));
      }
      setSelectedUserIds(new Set());
      showToast(ids.length === 1 && done === 1 ? 'Department confirmed' : `Departments confirmed for ${done} of ${ids.length} people`, done === ids.length ? 'success' : 'error');
    } catch {
      showToast('Failed to confirm departments', 'error');
    }
  };
  const selectedUnconfirmed = adminUsers.filter(u => u.departmentUnconfirmed && selectedUserIds.has(u.id)).map(u => u.id);

  const handleChangePassword = async (userId: string) => {
    if (newPw.length < MIN_PASSWORD_LENGTH) {
      showToast(PASSWORD_TOO_SHORT, 'error');
      return;
    }
    if (newPw !== confirmPw) {
      showToast('Passwords do not match', 'error');
      return;
    }
    setSavingPw(true);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: newPw }),
      });
      if (res.ok) {
        setChangingPasswordFor(null);
        setNewPw('');
        setConfirmPw('');
        showToast('Password updated, user sessions invalidated', 'success');
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to update password', 'error');
      }
    } catch {
      showToast('Failed to update password', 'error');
    } finally {
      setSavingPw(false);
    }
  };

  const handleToggleUserSso = async (userId: string, nextEnabled: boolean) => {
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sso_enabled: nextEnabled ? 1 : 0 }),
      });
      if (res.ok) {
        setAdminUsers(prev => prev.map(u => u.id === userId ? { ...u, ssoEnabled: nextEnabled } : u));
      } else {
        const data = await res.json();
        showToast(data.message || 'Failed to update SSO access', 'error');
      }
    } catch {
      showToast('Failed to update SSO access', 'error');
    }
  };

  const toggleSelectUser = (userId: string) => {
    setSelectedUserIds(prev => {
      const next = new Set(prev);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  };

  const handleBulkEnableSso = async () => {
    if (selectedUserIds.size === 0) return;
    setBulkEnablingSso(true);
    try {
      const ids = Array.from(selectedUserIds);
      const results = await Promise.all(
        ids.map(id =>
          fetch(`/api/admin/users/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sso_enabled: 1 }),
          })
        )
      );
      const succeeded = new Set(ids.filter((_, i) => results[i].ok));
      setAdminUsers(prev => prev.map(u => succeeded.has(u.id) ? { ...u, ssoEnabled: true } : u));
      setSelectedUserIds(new Set());
      if (succeeded.size === ids.length) {
        showToast(`SSO enabled for ${succeeded.size} user${succeeded.size === 1 ? '' : 's'}`, 'success');
      } else {
        showToast(`SSO enabled for ${succeeded.size} of ${ids.length} users`, 'error');
      }
    } catch {
      showToast('Failed to bulk-enable SSO', 'error');
    } finally {
      setBulkEnablingSso(false);
    }
  };

  const handleLinkAgent = async (userId: string, linkedCoworkUserId: string | null) => {
    setLinkingAgentFor(userId);
    try {
      const res = await fetch(`/api/admin/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ linkedCoworkUserId }),
      });
      if (res.ok) {
        setAdminUsers(prev =>
          prev.map(u => u.id === userId ? { ...u, linkedCoworkUserId } : u)
        );
        showToast(linkedCoworkUserId ? 'Person linked' : 'Person unlinked', 'success');
      } else {
        showToast('Failed to update the link', 'error');
      }
    } catch {
      showToast('Failed to update the link', 'error');
    } finally {
      setLinkingAgentFor(null);
    }
  };

  const handleResetMfa = async (userId: string, email: string) => {
    const isAdmin = adminUsers.find(u => u.id === userId)?.role === 'admin';
    if (!window.confirm(`Turn off two-factor for ${email}?\n\n${isAdmin
      ? 'They sign in with just their password until they turn it on again, on Admin → Access & Keys.'
      : 'They will sign in with just their password. Only admins have a page to turn it back on, so they cannot do it themselves.'}`)) return;
    setResettingMfaFor(userId);
    try {
      const res = await fetch(`/api/admin/users/${userId}/reset-mfa`, { method: 'POST' });
      if (res.ok) {
        showToast(`Two-factor turned off for ${email}`, 'success');
        setAdminUsers(prev => prev.map(u => u.id === userId ? { ...u, totpEnabled: false } : u));
      } else {
        showToast('Could not turn off two-factor', 'error');
      }
    } catch {
      showToast('Could not turn off two-factor', 'error');
    } finally {
      setResettingMfaFor(null);
    }
  };

  const adminCount = Array.isArray(adminUsers) ? adminUsers.filter(u => u.role === 'admin').length : 0;

  return (
    <>
      {/* Users */}
      <Panel
        title="Users"
        right={!showAddForm ? (
          <button type="button" onClick={() => setShowAddForm(true)} className={B.secondary}>
            + Add user
          </button>
        ) : undefined}
        flush
      >
        {/* Add user form */}
        {showAddForm && (
          <div className="px-4 py-4 border-b border-[#EAEAEA] bg-[#FAFAFA]">
            <p className="m-0 mb-3 text-[14px] font-semibold text-[#0A0A0A]">New user</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-3xl">
              <FormField label={<>Email <span className="text-[#B42318]">*</span></>}>
                <input
                  type="email"
                  value={newEmail}
                  onChange={e => setNewEmail(e.target.value)}
                  className={cx(B.input, 'w-full')}
                  placeholder="user@example.com"
                />
              </FormField>
              <FormField label="Display name">
                <input
                  type="text"
                  value={newDisplayName}
                  onChange={e => setNewDisplayName(e.target.value)}
                  className={cx(B.input, 'w-full')}
                  placeholder="Optional"
                />
              </FormField>
              <FormField label={<>Password <span className="text-[#B42318]">*</span></>}>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  className={cx(B.input, 'w-full')}
                  placeholder={`Min ${MIN_PASSWORD_LENGTH} characters`}
                />
              </FormField>
              <FormField label="Role">
                <select
                  value={newRole}
                  onChange={e => { setNewRole(e.target.value); setNewDepartment(''); }}
                  className={cx(B.select, 'w-full text-[14px]')}
                >
                  <RoleOptions customRoles={customRoles} />
                </select>
              </FormField>
              {asksForDepartment(newRole, roleLookup) && (
                <FormField
                  label={<>Department <span className="text-[#8F8F8F] font-normal">(optional)</span></>}
                  hint={newUserDepartmentHint(newRole, newDepartment, roleLookup)}
                >
                  <select
                    value={newDepartment}
                    onChange={e => setNewDepartment(e.target.value)}
                    className={cx(B.select, 'w-full text-[14px]')}
                  >
                    <option value="">Not set</option>
                    {allDepartments.map(d => (
                      <option key={d} value={d}>{d}</option>
                    ))}
                  </select>
                </FormField>
              )}
            </div>
            <div className="flex gap-2 pt-4">
              <button
                type="button"
                onClick={handleCreateUser}
                disabled={creatingUser}
                className={B.primary}
              >
                {creatingUser ? 'Creating...' : 'Create'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(false);
                  setNewEmail('');
                  setNewDisplayName('');
                  setNewPassword('');
                  setNewRole('admin');
                  setNewDepartment('');
                }}
                className={B.secondary}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Users table */}
        {adminUsers.length === 0 ? (
          <div className="p-4"><Muted>No sign-in accounts.</Muted></div>
        ) : (
          <>
            {selectedUserIds.size > 0 && (
              <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-2 border-b border-[#F2F2F2] bg-[#F5F8FF]">
                <span className="text-[13px] text-[#185A71] font-medium tabular-nums">
                  {selectedUserIds.size} user{selectedUserIds.size === 1 ? '' : 's'} selected
                </span>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={handleBulkEnableSso}
                    disabled={bulkEnablingSso}
                    className={B.primary}
                  >
                    {bulkEnablingSso ? 'Enabling...' : 'Enable SSO for selected'}
                  </button>
                  {selectedUnconfirmed.length > 0 && (
                    <button type="button" onClick={() => handleConfirmDepartments(selectedUnconfirmed)} className={B.secondary}>
                      Confirm departments
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSelectedUserIds(new Set())}
                    className={B.link}
                  >
                    Clear selection
                  </button>
                </div>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className={T.table}>
                <thead>
                  <tr className={T.headRow}>
                    <th className={cx(T.th, 'w-8')}>
                      <input
                        type="checkbox"
                        checked={adminUsers.length > 0 && selectedUserIds.size === adminUsers.length}
                        onChange={e => setSelectedUserIds(e.target.checked ? new Set(adminUsers.map(u => u.id)) : new Set())}
                        aria-label="Select all users"
                        className={CHECKBOX}
                      />
                    </th>
                    <th className={T.th}>Email</th>
                    <th className={T.th}>Display name</th>
                    <th className={T.th}>Role</th>
                    <th className={T.th}>Department</th>
                    <th className={T.th}>Linked person</th>
                    <th className={T.th}>SSO</th>
                    <th className={T.th}>Last login</th>
                    <th className={T.thRight}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {adminUsers.map(user => {
                    const isSelf = user.id === currentUserId;
                    const isLastAdmin = user.role === 'admin' && adminCount === 1;
                    const actionsDisabled = isSelf || isLastAdmin;

                    return (
                      <tr key={user.id} className={T.row}>
                        <td className={T.td}>
                          <input
                            type="checkbox"
                            checked={selectedUserIds.has(user.id)}
                            onChange={() => toggleSelectUser(user.id)}
                            aria-label={`Select ${user.email}`}
                            className={CHECKBOX}
                          />
                        </td>
                        <td className={cx(T.td, 'text-[#0A0A0A]')}>
                          <div className="flex items-center gap-2 flex-wrap">
                            {user.email}
                            {isSelf && (
                              <span className="text-[13px] text-[#8F8F8F]">(you)</span>
                            )}
                            {user.autoEnrolled && (
                              <Tag title="Added from their activity or an import. No password set yet.">auto-enrolled</Tag>
                            )}
                          </div>
                        </td>
                        <td className={T.tdMute}>
                          {user.displayName || <span className="text-[#B3B3B3]">not set</span>}
                        </td>
                        <td className={T.td}>
                          <RolePill role={user.role} label={user.roleName ?? roleChoiceLabel(user.roleChoice ?? user.role, customRoles)} />
                          {user.roleChoice === 'department' && <span className="block mt-1 text-[12px] text-[#8F8F8F]">Follows department</span>}
                        </td>
                        <td className={cx(T.tdMute, 'text-[13px]')}>
                          {user.department || <span className="text-[#8F8F8F]">Not set</span>}
                          {user.departmentUnconfirmed && (
                            <span className="block mt-1 whitespace-nowrap text-[12px] text-[#B54708]" title="Sent by their own computer. It gives no access until you confirm it.">
                              Not confirmed{' '}
                              <button type="button" onClick={() => handleConfirmDepartments([user.id])} aria-label={`Confirm the department for ${user.email}`} className={ROW_LINK}>
                                Confirm
                              </button>
                            </span>
                          )}
                        </td>
                        <td className={T.td}>
                          <PersonSelect
                            value={user.linkedCoworkUserId ?? ''}
                            people={people}
                            empty="Not linked"
                            disabled={linkingAgentFor === user.id}
                            onChange={id => handleLinkAgent(user.id, id || null)}
                            className="py-1 max-w-[160px] disabled:opacity-50"
                            title="Link this sign-in to the same person in Claude telemetry"
                          />
                        </td>
                        <td className={T.td}>
                          <Switch
                            checked={Boolean(user.ssoEnabled)}
                            onChange={() => handleToggleUserSso(user.id, !user.ssoEnabled)}
                            title={user.ssoEnabled ? 'SSO enabled. Click to disable' : 'SSO disabled. Click to enable'}
                            label={`SSO for ${user.email}`}
                          />
                        </td>
                        <td className={cx(T.tdMute, 'text-[13px] whitespace-nowrap')}>
                          {relativeTime(user.lastLoginAt)}
                        </td>
                        <td className={T.td}>
                          <div className="flex items-center justify-end gap-3 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => {
                                setChangingPasswordFor(user.id);
                                setNewPw('');
                                setConfirmPw('');
                              }}
                              className={ROW_LINK}
                            >
                              Change password
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setSettingDeptFor(user.id);
                                setNewDeptValue(user.department || '');
                                setDeptAddingNew(false);
                              }}
                              className={ROW_LINK}
                            >
                              Set dept
                            </button>
                            {user.totpEnabled && (
                              <button
                                type="button"
                                onClick={() => handleResetMfa(user.id, user.email)}
                                disabled={resettingMfaFor === user.id}
                                className="text-[13px] font-medium text-[#B54708] hover:underline disabled:text-[#B3B3B3] disabled:no-underline disabled:cursor-not-allowed"
                              >
                                {resettingMfaFor === user.id ? 'Turning off...' : 'Turn off two-factor'}
                              </button>
                            )}
                            <select
                              value={user.roleChoice ?? user.role}
                              disabled={actionsDisabled}
                              title={
                                isSelf
                                  ? 'Cannot change your own role'
                                  : isLastAdmin
                                  ? 'Cannot demote the last admin'
                                  : undefined
                              }
                              aria-label={`Role for ${user.email}`}
                              onChange={e => handleChangeRole(user, e.target.value)}
                              className={cx(B.select, 'py-1 disabled:text-[#B3B3B3] disabled:cursor-not-allowed')}
                            >
                              <RoleOptions customRoles={customRoles} />
                            </select>
                            <button
                              type="button"
                              onClick={() => handleDeleteUser(user)}
                              disabled={actionsDisabled}
                              title={
                                isSelf
                                  ? 'Cannot delete your own account'
                                  : isLastAdmin
                                  ? 'Cannot delete the last admin'
                                  : undefined
                              }
                              className="text-[13px] font-medium text-[#B42318] hover:underline disabled:text-[#B3B3B3] disabled:no-underline disabled:cursor-not-allowed"
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>

      {/* Change Password Modal */}
      {changingPasswordFor && (() => {
        const target = adminUsers.find(u => u.id === changingPasswordFor);
        return (
          <Modal title="Change password" subtitle={target?.email} labelId="change-password-title">
            <div className="flex flex-col gap-3">
              <FormField label="New password">
                <input
                  type="password"
                  autoComplete="new-password"
                  autoFocus
                  value={newPw}
                  onChange={e => setNewPw(e.target.value)}
                  className={cx(B.input, 'w-full')}
                  placeholder={`Min ${MIN_PASSWORD_LENGTH} characters`}
                />
              </FormField>
              <FormField label="Confirm password">
                <input
                  type="password"
                  autoComplete="new-password"
                  value={confirmPw}
                  onChange={e => setConfirmPw(e.target.value)}
                  className={cx(B.input, 'w-full')}
                  placeholder="••••••••"
                />
              </FormField>
              <p className="m-0 text-[13px] text-[#8F8F8F]">All active sessions for this user will be signed out.</p>
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleChangePassword(changingPasswordFor)}
                  disabled={savingPw}
                  className={B.primary}
                >
                  {savingPw ? 'Saving...' : 'Update password'}
                </button>
                <button
                  type="button"
                  onClick={() => { setChangingPasswordFor(null); setNewPw(''); setConfirmPw(''); }}
                  className={B.secondary}
                >
                  Cancel
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}

      {/* Set Department Modal */}
      {settingDeptFor && (() => {
        const target = adminUsers.find(u => u.id === settingDeptFor);
        // Saving the same department again does not confirm it (app/api/admin/users/[id]/route.ts).
        const stillUnconfirmed = !!target?.departmentUnconfirmed && tidyDepartment(newDeptValue) === tidyDepartment(target.department);
        const roleNote = !target ? null : stillUnconfirmed
          ? 'Nobody has confirmed this department, and saving it again does not. Select Confirm beside it in the table.'
          : departmentRoleNote(target, newDeptValue.trim(), roleLookup);
        const person = target?.linkedCoworkUserId ?? target?.joinsUserId;
        const otherNotes = !target || !person || tidyDepartment(newDeptValue) === tidyDepartment(target.department) ? []
          : otherAccountsNotes(adminUsers.filter(u => u.id !== target.id && u.linkedCoworkUserId === person), newDeptValue, roleLookup);
        return (
          <Modal title="Set department" subtitle={target?.email} labelId="set-department-title">
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="set-dept-select" className="text-[14px] font-medium text-[#0A0A0A]">Department</label>
                <select
                  id="set-dept-select"
                  autoFocus
                  value={deptAddingNew ? '__new__' : newDeptValue}
                  onChange={e => {
                    if (e.target.value === '__new__') {
                      setDeptAddingNew(true);
                      setNewDeptValue('');
                    } else {
                      setDeptAddingNew(false);
                      setNewDeptValue(e.target.value);
                    }
                  }}
                  className={cx(B.select, 'w-full text-[14px]')}
                >
                  <option value="">Not set</option>
                  {allDepartments.map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                  <option value="__new__">+ Add a new department…</option>
                </select>
                {deptAddingNew && (
                  <input
                    autoFocus
                    type="text"
                    value={newDeptValue}
                    onChange={e => setNewDeptValue(e.target.value)}
                    placeholder="New department name"
                    aria-label="New department name"
                    className={cx(B.input, 'w-full')}
                  />
                )}
              </div>
              <p className="m-0 text-[13px] text-[#8F8F8F]">
                {target && !stillUnconfirmed && departmentAccessNote(target, tidyDepartment(newDeptValue), roleLookup)}
              </p>
              {roleNote && <p className="m-0 text-[13px] text-[#B54708]">{roleNote}</p>}
              {otherNotes.map(n => <p key={n} className="m-0 text-[13px] text-[#B54708]">{n}</p>)}
              <div className="flex gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleSetDepartment(settingDeptFor)}
                  className={B.primary}
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => { setSettingDeptFor(null); setNewDeptValue(''); setDeptAddingNew(false); }}
                  className={B.secondary}
                >
                  Cancel
                </button>
              </div>
            </div>
          </Modal>
        );
      })()}
    </>
  );
}
