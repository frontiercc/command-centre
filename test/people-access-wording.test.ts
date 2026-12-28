// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// People and access screens: what each says it does, for the role in front of it.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanMfaCode, mfaCodeProblem, mfaCodeReady } from '@/lib/auth/mfa-code';
import { BASE_ROLE_NAMES, NAV_PAGES, addedPageNote, baseReaches, promptTextNote, type BaseRole } from '@/lib/auth/nav-catalogue';
import { confirmDepartmentsQuestion, departmentRoleNote, departmentRoleQuestion } from '@/lib/auth/role-changes';
import { accountDepartmentNote, asksForDepartment, departmentAccessNote, departmentSaveNotes, newUserDepartmentHint, savedSpelling } from '@/lib/auth/department-access';
import { accountsOutOfLine, accountsToChange } from '@/lib/directory/department-accounts';
import { resetEmailProblem } from '@/components/admin/security/reset-email';
import { resetLinkOriginFrom } from '@/lib/email/reset-link';

const read = (f: string) => readFileSync(f, 'utf8').replace(/\s+/g, ' ');

describe('the second sign-in step', () => {
  it('takes a 6-digit code, spaced or not, and a recovery code in any case, with or without its hyphen', () => {
    expect(cleanMfaCode('123 456')).toBe('123456');
    expect(cleanMfaCode('123-456')).toBe('123456');
    expect(cleanMfaCode('23456-7')).toBe('23456-7');
    expect(cleanMfaCode(' abcde-fgh23 ')).toBe('ABCDE-FGH23');
    for (const c of ['123456', 'ABCDE-FGH23', 'ABCDEFGH23']) expect(mfaCodeReady(c), c).toBe(true);
    for (const c of ['', '12345', '1234567', 'ABCDE-FGH2', 'ABCDEF']) expect(mfaCodeReady(c), c).toBe(false);
    for (const c of ['', '123456', 'ABCDE-FGH23']) expect(mfaCodeProblem(c), c).toBeNull();
    expect(mfaCodeProblem('1234')).toBe('An authenticator code has 6 digits.');
    expect(mfaCodeProblem('ABCDE-F')).toBe('A recovery code has 10 letters and digits.');
    expect(read('app/admin/login/page.tsx')).toContain('mfaLeft && mfaCodeProblem(mfaCode)');
    expect(read('app/admin/login/page.tsx')).toContain('setMfaCode(cleanMfaCode(e.target.value))');
  });
});

describe('Roles, a page added to a role', () => {
  it('says what it opens, on every added page but a person’s own', () => {
    for (const base of ['viewer', 'pulse', 'cowork', 'code'] as BaseRole[]) {
      for (const p of NAV_PAGES) {
        const note = addedPageNote(base, p.key);
        if (baseReaches(base, p.key) || p.key === 'pulse.me' || p.key === 'code.me') expect(note, p.key).toBeNull();
        else expect(note, p.key).toMatch(/as a Manager sees it$/);
      }
    }
    expect(addedPageNote('viewer', 'pulse.users')).toBe('Shows the whole organisation, as a Manager sees it');
    expect(addedPageNote('pulse', 'finops.overview')).toContain("everyone's spend");
    expect(addedPageNote('pulse', 'finops.spendreview')).toContain("everyone's spend");
    // A Manager sees these for their own department only (lib/pulse/coaching-scope.ts, app/api/events/route.ts).
    expect(addedPageNote('viewer', 'audit')).toContain("own department");
    expect(addedPageNote('viewer', 'pulse.coaching')).toContain("own department");
  });
});

describe('Roles, See prompt text', () => {
  const own = (base: BaseRole) => NAV_PAGES.filter(p => baseReaches(base, p.key)).map(p => p.key);
  it('says when it shows nobody else’s prompts, and what else is needed', () => {
    for (const base of ['viewer', 'pulse', 'cowork', 'code'] as BaseRole[]) {
      expect(promptTextNote(base, [...own(base), 'prompts']), base).toBe("Shows nobody else's prompts on its own. Tick Audit Log too, and make sure each person has a confirmed department.");
      // A page that never shows a prompt does not help.
      expect(promptTextNote(base, [...own(base), 'prompts', 'finops.overview', 'code.coaching']), base).toContain('Tick Audit Log too');
      for (const page of ['audit', 'finops.spendreview', 'admin.pulse']) {
        expect(promptTextNote(base, [...own(base), 'prompts', page]), `${base} ${page}`).toMatch(/^Shows what people in the person's own department typed, on /);
      }
    }
    expect(promptTextNote('viewer', [...own('viewer'), 'prompts', 'audit', 'pulse.users', 'code.users'])).toBe("Shows what people in the person's own department typed, on Work Pulse Users, Developer Pulse Users and Audit Log.");
    expect(promptTextNote('pulse', [...own('pulse'), 'prompts', 'alerts'])).toMatch(/typed, on Alerts\.$/);
    // Alerts is a Viewer's own page, so there it keeps a Viewer's rule: no prompts.
    expect(promptTextNote('viewer', [...own('viewer'), 'prompts', 'alerts'])).toContain('on its own');
  });
  it('says nothing for a Manager, who has it anyway, unless every page that shows prompts is off', () => {
    expect(promptTextNote('manager', own('manager'))).toBeNull();
    expect(promptTextNote('manager', ['prompts', 'dashboard'])).toContain('Tick Audit Log too');
  });
});

const lookup = {
  roles: [
    ...(Object.entries(BASE_ROLE_NAMES) as Array<[BaseRole, string]>).map(([key, name]) => ({ key: key as string, name, base: key, off: [] as string[], extra: [] as string[] })),
    { key: 'r_1', name: 'Lead', base: 'viewer' as BaseRole, off: [], extra: ['audit', 'pulse.coaching'] },
  ],
  departmentRoles: { Finance: 'manager' },
};

describe('a role that comes with a department', () => {
  const follower = { role: 'pulse', roleChoice: 'department', roleName: 'Pulse (Work and Developer)' };
  it('asks with the numbers, and mentions people waiting for confirmation', () => {
    const q = departmentRoleQuestion({ department: 'Finance', roleName: 'Manager', changes: [{ from: 'Pulse', to: 'Manager', people: 2 }, { from: 'Viewer', to: 'Manager', people: 1 }], unconfirmed: 1 });
    expect(q).toContain('Give Finance the role Manager?');
    expect(q).toContain('3 people will change role now: 2 from Pulse to Manager, 1 from Viewer to Manager.');
    expect(q).toContain('1 person in Finance has a department nobody has confirmed. They get nothing from it until');
    const off = departmentRoleQuestion({ department: 'Finance', roleName: null, changes: [], unconfirmed: 4 });
    expect(off).toBe("Remove the role Finance has?\n\nNobody's role changes now.");
    expect(confirmDepartmentsQuestion(5, [{ from: 'Pulse', to: 'Manager', people: 1 }])).toBe("Confirm the departments of 5 people?\n\nIt opens each person's own department to them, on the pages their role has.\n\n1 person will change role: 1 from Pulse to Manager.");
  });
  it('is named beside Set dept, for someone who follows their department and someone who does not', () => {
    expect(departmentRoleNote(follower, ' finance', lookup)).toBe('Their role follows their department, so it changes from Pulse (Work and Developer) to Manager.');
    expect(departmentRoleNote({ ...follower, roleName: 'Manager' }, '', lookup)).toContain('from Manager to Pulse (Work and Developer)');
    expect(departmentRoleNote(follower, 'Sales', lookup)).toBeNull();
    expect(departmentRoleNote({ role: 'viewer', roleChoice: 'viewer', roleName: 'Viewer' }, 'Finance', lookup)).toContain('so theirs stays Viewer');
    expect(departmentRoleNote({ role: 'admin', roleChoice: 'admin', roleName: 'Admin' }, 'Finance', lookup)).toBeNull();
    expect(departmentRoleNote(follower, 'Finance', null)).toContain('can change with it');
  });
});

describe('Access & Keys, a department for each role', () => {
  const hint = (role: string, department = 'Finance', l: typeof lookup | null = lookup) => newUserDepartmentHint(role, department, l);
  it('asks for one for every role but Admin, and Viewer only once it has a page that depends on it', () => {
    expect(asksForDepartment('admin', lookup)).toBe(false);
    expect(asksForDepartment('viewer', lookup)).toBe(false);
    const withAudit = { ...lookup, roles: lookup.roles.map(r => (r.key === 'viewer' ? { ...r, extra: ['audit'] } : r)) };
    expect(asksForDepartment('viewer', withAudit)).toBe(true);
    const withFinops = { ...lookup, roles: lookup.roles.map(r => (r.key === 'viewer' ? { ...r, extra: ['finops.overview'] } : r)) };
    expect(asksForDepartment('viewer', withFinops)).toBe(false);
    for (const role of ['manager', 'pulse', 'cowork', 'code', 'department', 'r_1']) expect(asksForDepartment(role, lookup)).toBe(true);
  });
  it('says what it opens, by role', () => {
    expect(hint('manager')).toBe("It opens So What, Team Coaching, the Audit Log, the board pack and people's prompts for Finance only.");
    expect(hint('manager', '')).toBe("Without a department, So What, Team Coaching, the Audit Log, the board pack and people's prompts show nothing.");
    expect(hint('pulse')).toBe("It shows them their colleagues' work in Finance on Work Pulse and Developer Pulse.");
    expect(hint('cowork', '')).toBe('Without a department, Work Pulse shows only their own work.');
    // A custom role is described by its own pages.
    expect(hint('r_1')).toBe('It opens Team Coaching and the Audit Log for Finance only.');
    expect(hint('department')).toMatch(/^Gives them the role Manager\. It opens So What/);
    expect(hint('pulse', 'Finance', null)).toBeTruthy();
  });
  it('is the same on Set dept and User Insights, Viewer and Admin included', () => {
    const say = (role: string, department: string) => departmentAccessNote({ role, roleChoice: role }, department, lookup);
    for (const r of ['manager', 'pulse', 'cowork', 'code']) expect(say(r, 'Finance')).toBe(hint(r));
    expect(say('viewer', 'Finance')).toBe("It doesn't change what they can see, only which department their own work counts in.");
    expect(say('admin', 'Finance')).toMatch(/^Admins see every department, whatever theirs is/);
    // Someone who follows the department is described with the role it gives.
    expect(departmentAccessNote({ role: 'pulse', roleChoice: 'department' }, 'Finance', lookup)).toBe(hint('manager'));
    expect(read('components/admin/security/UsersPanel.tsx')).toContain('departmentAccessNote(');
    expect(read('app/admin/users/[id]/page.tsx')).toContain('departmentSaveNotes(');
  });
  it('shows no error codes, and an admin’s own department', () => {
    const page = read('components/admin/security/UsersPanel.tsx');
    expect(page).not.toMatch(/data\.error|not applicable|New admin user|Admin user created/);
  });
});

describe('User Insights, a sign-in account that differs', () => {
  const acc = (id: string, department: string | null, createdAt: number) => ({ id, department, createdAt });
  it('changes the accounts that name a department, else the oldest, and says when they differ', () => {
    expect(accountsToChange([acc('b', null, 2), acc('a', 'Ops', 3), acc('c', 'Ops', 4)]).map(a => a.id)).toEqual(['a', 'c']);
    expect(accountsToChange([acc('b', null, 2), acc('a', ' ', 1)]).map(a => a.id)).toEqual(['a']);
    expect(accountsToChange([])).toEqual([]);
    expect(accountsOutOfLine('Sales', [acc('a', 'Ops', 1), acc('b', null, 2)]).map(a => a.id)).toEqual(['a']);
    expect(accountsOutOfLine('Ops', [acc('a', 'Ops ', 1)])).toEqual([]);
  });
});

describe('User Insights, before a department is saved', () => {
  const base = { id: 'a', email: 'a@x.test', createdAt: 1, department: 'Finance', role: 'viewer', roleChoice: 'viewer', roleName: 'Viewer' };
  const pulse = { ...base, role: 'pulse', roleChoice: 'department', roleName: 'Pulse (Work and Developer)' };
  it('names what the account has, truthfully for every role', () => {
    expect(accountDepartmentNote(base, lookup)).toBe("Their sign-in account has Finance. It doesn't change what they can see, only which department their own work counts in.");
    expect(accountDepartmentNote({ ...base, role: 'admin', roleChoice: 'admin' }, lookup)).toMatch(/^Their sign-in account has Finance\. Admins see every department/);
    expect(accountDepartmentNote({ ...base, department: null, role: 'pulse', roleChoice: 'pulse' }, lookup)).toBe('Their sign-in account has no department. Without a department, Work Pulse and Developer Pulse show only their own work.');
    expect(accountDepartmentNote({ ...pulse, departmentUnconfirmed: true }, lookup)).toBe('Their sign-in account has Finance. Only their own computer has named it, so it opens nothing until it is confirmed.');
  });
  it('says what changes on the account, and when it confirms a department', () => {
    expect(departmentSaveNotes([pulse], 'Finance', lookup, 'Saving also')).toEqual([]);
    const [confirms] = departmentSaveNotes([{ ...pulse, departmentUnconfirmed: true }], 'Finance', lookup, 'Saving also');
    expect(confirms).toMatch(/^Saving also confirms Finance on their sign-in account, where only their own computer had named it\. Their role follows .* to Manager\. It opens /);
    const two = departmentSaveNotes([{ ...base, department: 'Ops' }, { ...pulse, id: 'b', email: 'b@x.test', createdAt: 2, departmentUnconfirmed: true }], 'Finance', lookup, 'It');
    expect(two[0]).toMatch(/^It changes their sign-in account a@x\.test from Ops to Finance\./);
    expect(two[1]).toMatch(/^It confirms Finance on their sign-in account b@x\.test,/);
  });
  it('sends the department only when it was changed, and has its own control for a mismatch', () => {
    const page = read('app/admin/users/[id]/page.tsx');
    expect(page).toContain('...(deptChanged ? { department: department || null } : {})');
    expect(page).toContain('for both');
    // Without their accounts, what a department would change is unknown, so it cannot be saved.
    expect(page).toContain('t check their sign-in account');
    expect(page).toContain("disabled={saving || (deptChanged && accountsState !== 'ready')}");
  });
  it('says when a typed spelling was replaced', () => {
    expect(savedSpelling('Finance', 'finance')).toBe('Saved as finance, the spelling already in use');
    expect(savedSpelling(' finance ', 'finance')).toBeNull();
    expect(savedSpelling('', null)).toBeNull();
    expect(read('components/admin/security/UsersPanel.tsx').match(/savedSpelling\(/g)).toHaveLength(2);
    expect(read('app/admin/users/[id]/page.tsx')).toContain('savedSpelling(');
  });
});

describe('two-factor', () => {
  it('has one name for turning it off, and says a non-admin has no page to turn it back on', () => {
    for (const f of ['components/admin/security/UsersPanel.tsx', 'components/admin/security/TwoFactorPanel.tsx']) {
      expect(read(f)).toContain('Turn off two-factor');
      expect(read(f), f).not.toMatch(/>[^<{]*(Reset MFA|2FA)|'(Reset MFA|Failed to (reset|disable|start) MFA[^']*|[^']*2FA)'/);
    }
    expect(read('components/admin/security/UsersPanel.tsx')).toContain('Only admins have a page to turn it back on');
  });
});

describe('Email (SMTP)', () => {
  it('knows when a reset link has no address to point at', () => {
    expect(resetLinkOriginFrom('', '')).toBeNull();
    expect(resetLinkOriginFrom('not a url', 'https://hub.example.com/x')).toBe('https://hub.example.com');
    expect(resetLinkOriginFrom('javascript:alert(1)', '')).toBeNull();
  });
  it('says what really happens to someone who asks for a reset, with and without a mail server', () => {
    expect(resetEmailProblem({ mailServer: true, address: true })).toBeNull();
    expect(resetEmailProblem({ mailServer: true, address: false })).toContain('is told a link has been sent');
    for (const address of [true, false]) {
      const said = resetEmailProblem({ mailServer: false, address })!;
      expect(said).toContain('a mail server');
      expect(said).toContain("this Hub's address");
      expect(said).not.toContain('is told a link');
      expect(said).toContain('Password reset email is not configured. Please contact an admin.');
    }
    expect(read('app/admin/login/page.tsx')).toContain('Password reset email is not configured. Please contact an admin.');
  });
});

describe('wording that must stay true', () => {
  it.each([
    ['app/admin/users/page.tsx', 'They can still sign in, and their activity is still collected and counted.', /soft-deactivated|3-day delay/],
    ['app/admin/users/[id]/page.tsx', 'Last 14 active days', /Claude Desktop Teams/],
    ['components/admin/DepartmentSyncPanel.tsx', 'Departments set by hand are kept', /never roles/],
    ['components/admin/security/ApiKeysForm.tsx', 'href="/admin/access-audit"', /full audit log/],
    ['components/admin/system/SupportPanel.tsx', 'read it before you share the file', /automatically redacted/],
    ['components/admin/system/FinOpsPanel.tsx', 'any role given it on Admin → Roles', /manager roles only/],
    ['components/admin/system/GeneralPanel.tsx', 'Background job interval', /Ingest interval/],
    ['components/admin/system/DigestPanel.tsx', 'Admin → Access & Keys', /Security tab/],
    ['components/admin/system/DiagnosticsPanel.tsx', 'Database connection check', /integrity check/],
    ['components/admin/SystemHealthCard.tsx', 'own logs', /CloudWatch/],
    ['components/layout/PrecisionSidebar.tsx', "code: 'Developer Pulse'", /'Member'/],
    ['app/admin/overview/page.tsx', 'active users', /total users/],
    ['app/admin/layout.tsx', 'Your role doesn&apos;t include this page', /permission to access the admin area/],
    ['app/admin/ingestion/page.tsx', 'Each new person gets a sign-in account', /^$/],
    ['app/pulse/code/users/page.tsx', "d.error === 'no_department'", /^$/],
    ['app/pulse/users/page.tsx', '{NO_DEPARTMENT_MESSAGE}', /have a department set yet|No department assigned/],
    ['app/pulse/dept/page.tsx', "d.error === 'no_department'", /^$/],
  ])('%s', (file, says, never) => {
    expect(read(file)).toContain(says);
    expect(read(file)).not.toMatch(never);
  });
});
