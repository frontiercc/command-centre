// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// What the panels of the Access & Keys page (app/admin/security) share: types, fields, switch and modal.
import { useId } from 'react';
import type { ReactNode } from 'react';
import SecretRemoveButton from '@/components/admin/SecretRemoveButton';
import { Pill, B, cx } from '@/components/precision/ui';
import type { BaseRole } from '@/lib/auth/nav-catalogue';

/** The answer of GET /api/config, as the panels read it. */
export type LoadedConfig = Record<string, unknown>;

export type TestStatus = 'idle' | 'testing' | 'success' | 'error';

export interface AdminUser {
  id: string;
  email: string;
  displayName: string | null;
  role: 'admin' | 'viewer' | 'manager' | 'cowork' | 'code' | 'pulse';
  /** What the role picker shows: a role key, or 'department'. */
  roleChoice?: string;
  /** The role the account has right now, its department's included. */
  roleName?: string;
  department: string | null;
  /** Only their own computer has named it: it gives no access until an admin or the directory confirms it. */
  departmentUnconfirmed?: boolean;
  linkedCoworkUserId: string | null;
  /** Not linked yet: the record a change of its department links it to. */
  joinsUserId?: string | null;
  createdAt: string;
  lastLoginAt: string | number | null;
  totpEnabled?: boolean;
  otelPending?: boolean;
  autoEnrolled?: boolean;
  ssoEnabled?: boolean;
}

export interface AgentRow {
  id: string;
  display_name: string | null;
}

export interface ActiveSession {
  id: string;
  userId: string;
  email: string;
  displayName: string | null;
  role: 'admin' | 'viewer' | 'manager' | 'cowork' | 'code' | 'pulse';
  /** The role the account has right now, its department's included. */
  roleName?: string;
  createdAt: number;
  expiresAt: number;
  ipAddress: string | null;
  userAgent: string | null;
  isCurrent: boolean;
}

export function relativeTime(value: string | number | null): string {
  if (value == null) return 'Never';
  // Handle Unix seconds (number) or ISO date string
  const ms = typeof value === 'number'
    ? value * 1000
    : /^\d+$/.test(value) ? Number(value) * 1000 : new Date(value).getTime();
  if (isNaN(ms)) return 'Never';
  const diff = Date.now() - ms;
  if (diff < 0) return 'Just now';
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? '' : 's'} ago`;
  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? '' : 's'} ago`;
}

export const CHECKBOX = 'h-3.5 w-3.5 rounded-[6px] border-[#DADADA] accent-[#0A0A0A] cursor-pointer';
export const ROW_LINK = 'text-[13px] font-medium text-[#1F6F8B] hover:underline';
export const DANGER_SOLID = 'inline-flex items-center justify-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-[10px] bg-[#B42318] text-white hover:bg-[#912018] disabled:opacity-50 disabled:cursor-not-allowed';

/** Test button: outline when idle, tinted green/red after a result. */
export function testButtonClass(status: TestStatus): string {
  const base = 'inline-flex items-center justify-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-[10px] border whitespace-nowrap disabled:cursor-not-allowed';
  if (status === 'success') return cx(base, 'border-[#B7E4C7] bg-[#F1FBF4] text-[#14532D]');
  if (status === 'error') return cx(base, 'border-[#F3C0BB] bg-[#FFF5F4] text-[#B42318]');
  if (status === 'testing') return cx(base, 'border-[#DADADA] bg-[#FAFAFA] text-[#666666]');
  return cx(base, 'border-[#DADADA] bg-white text-[#0A0A0A] hover:bg-[#FAFAFA]');
}

const ROLE_LABEL: Record<AdminUser['role'], string> = {
  admin: 'Admin',
  manager: 'Manager',
  viewer: 'Viewer',
  cowork: 'Work Pulse',
  code: 'Developer Pulse',
  pulse: 'Pulse',
};

export function RolePill({ role, label }: { role: AdminUser['role']; label?: string }) {
  return <Pill tone={role === 'admin' ? 'info' : 'neutral'}>{label ?? ROLE_LABEL[role] ?? 'Viewer'}</Pill>;
}

/** A role an admin added on Admin → Roles. */
export interface CustomRole { key: string; name: string; base: BaseRole }

/** The role picker's choices: the built-in roles, added roles (Admin → Roles), and following the department. */
export function RoleOptions({ customRoles }: { customRoles: CustomRole[] }) {
  return (
    <>
      <option value="admin">Admin</option>
      <option value="manager">Manager</option>
      <option value="viewer">Viewer</option>
      <option value="cowork">Work Pulse</option>
      <option value="code">Developer Pulse</option>
      <option value="pulse">Pulse (Work and Developer)</option>
      {customRoles.map(r => <option key={r.key} value={r.key}>{r.name}</option>)}
      <option value="department">Follow department</option>
    </>
  );
}

export function roleChoiceLabel(choice: string, customRoles: CustomRole[]): string {
  if (choice === 'department') return 'Follows department';
  return customRoles.find(r => r.key === choice)?.name ?? ROLE_LABEL[choice as AdminUser['role']] ?? choice;
}

/** Form field: label above the control, optional 12px grey hint below. */
export function FormField({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-[14px] font-medium text-[#0A0A0A] min-w-0">
      {/* One element, so text plus a required-field star stays on one line. */}
      <span>{label}</span>
      <span className="font-normal">{children}</span>
      {hint && <span className="text-[13px] font-normal text-[#8F8F8F] leading-5">{hint}</span>}
    </label>
  );
}

/** On/off switch: black when on, #DADADA when off. */
export function Switch({ checked, onChange, label, title, disabled }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative inline-flex h-5 w-[34px] shrink-0 rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1F6F8B]/30 disabled:opacity-50 disabled:cursor-not-allowed',
        checked ? 'bg-[#0A0A0A]' : 'bg-[#DADADA]',
      )}
    >
      <span
        aria-hidden="true"
        className={cx('absolute top-[3px] h-3.5 w-3.5 rounded-full bg-white transition-[left]', checked ? 'left-[17px]' : 'left-[3px]')}
      />
    </button>
  );
}

/** Modal: white, 1px #EAEAEA border, 10px corners, translucent ink backdrop. */
export function Modal({ title, subtitle, labelId, wide = false, children }: {
  title: ReactNode;
  subtitle?: ReactNode;
  labelId: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 bg-[rgba(10,10,10,0.25)] flex items-center justify-center z-50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelId}
        className={cx('bg-white border border-[#EAEAEA] rounded-[16px] w-full', wide ? 'max-w-md' : 'max-w-sm')}
      >
        <div className="px-4 py-3 border-b border-[#EAEAEA]">
          <h3 id={labelId} className="m-0 text-[14px] font-semibold text-[#0A0A0A]">{title}</h3>
          {subtitle && <p className="m-0 mt-0.5 text-[13px] text-[#8F8F8F]">{subtitle}</p>}
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

export function ApiKeyField({
  label,
  value,
  onChange,
  hint,
  testStatus = 'idle',
  onTest,
  configKey,
  resetsNote,
  onRemoved,
  placeholder = 'sk-ant-...',
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint: string;
  testStatus?: TestStatus;
  onTest: () => void;
  configKey?: string;
  resetsNote?: string;
  onRemoved?: () => void;
  placeholder?: string;
}) {
  const inputId = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={inputId} className="text-[14px] font-medium text-[#0A0A0A]">{label}</label>
      <div className="flex gap-2">
          <input
            id={inputId}
            type="text"
            value={value}
            onChange={e => onChange(e.target.value)}
            className={cx(B.input, 'flex-1 min-w-0 font-mono')}
            placeholder={placeholder}
          />
          <button
            type="button"
            onClick={onTest}
            disabled={testStatus === 'testing'}
            className={testButtonClass(testStatus)}
          >
            {testStatus === 'testing' ? (
              <span className="flex items-center gap-1">
                <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
                </svg>
                Testing
              </span>
            ) : testStatus === 'success' ? (
              'Connected'
            ) : testStatus === 'error' ? (
              'Failed'
            ) : (
              'Test'
            )}
          </button>
          {configKey && onRemoved && (
            <SecretRemoveButton
              configKey={configKey}
              label={label}
              hasValue={value.length > 0}
              resetsNote={resetsNote}
              onRemoved={onRemoved}
            />
          )}
      </div>
      {hint && <span className="text-[13px] text-[#8F8F8F] leading-5">{hint}</span>}
    </div>
  );
}
