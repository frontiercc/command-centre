// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// The question before everything recorded about a person is erased. The Users list and the person's
// own page both ask it.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Modal } from '@/components/admin/precision-admin';
import { B } from '@/components/precision/ui';

interface Props {
  userId: string;
  email: string | null;
  /** The person's name, or their email without one. */
  name: string;
  deleting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function DeletePersonDialog(props: Props) {
  // Null until the settings have been read, or when they could not be.
  const [complianceKey, setComplianceKey] = useState<boolean | null>(null);
  const [activityFeed, setActivityFeed] = useState(false);
  /** Whether they have a sign-in account: null until read, or when it could not be. */
  const [account, setAccount] = useState<boolean | null>(null);
  const { userId, email } = props;
  useEffect(() => {
    fetch('/api/admin/users')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then((d: { users?: Array<{ email?: string; linkedCoworkUserId?: string | null }> }) => {
        const same = (email ?? '').trim().toLowerCase();
        setAccount((d.users ?? []).some(a => a.linkedCoworkUserId === userId || (same !== '' && (a.email ?? '').trim().toLowerCase() === same)));
      })
      .catch(() => {});
  }, [userId, email]);
  useEffect(() => {
    fetch('/api/config')
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => {
        setComplianceKey(Boolean(d.complianceAccessKey));
        setActivityFeed(Boolean(d.complianceAccessKey) && String(d.complianceActivitySyncEnabled) === 'true');
      })
      .catch(() => {});
  }, []);
  return <DeletePersonDialogView {...props} complianceKey={complianceKey} activityFeed={activityFeed} account={account} />;
}

export function DeletePersonDialogView({ name, complianceKey, activityFeed, account, deleting, onCancel, onConfirm }: Omit<Props, 'userId' | 'email'> & { complianceKey: boolean | null; activityFeed: boolean; account: boolean | null }) {
  const link = 'text-[#1F6F8B] hover:underline';
  return (
    <Modal labelledBy="delete-person-title">
      <div className="px-4 py-3 border-b border-[#EAEAEA]">
        <h3 id="delete-person-title" className="m-0 text-[14px] font-semibold text-[#0A0A0A]">Delete all data for {name}?</h3>
      </div>
      <div className="px-4 py-4 flex flex-col gap-2.5 text-[14px] leading-5 text-[#4D4D4D]">
        <p className="m-0">
          Their prompts, activity, figures, spend history and alerts are deleted for good. Closed FinOps months and saved
          reports keep the amounts, under &ldquo;Erased person&rdquo;.
        </p>
        {account !== false && (
          <p className="m-0">
            {account ? 'Their sign-in account stays' : 'If they have a sign-in account, it stays'}; remove it
            in <Link href="/admin/security" className={link}>Access &amp; Keys</Link>.
          </p>
        )}
        <p className="m-0">
          New activity is still recorded
          {complianceKey ? ', and a Claude conversation still going can bring back its earlier messages'
            : complianceKey === null ? ', and with Anthropic’s Compliance API connected, a Claude conversation still going can bring back its earlier messages' : ''}.
          {' '}To prevent that, first exclude them from monitoring in <Link href="/admin/ingestion" className={link}>Ingestion</Link>.
          {activityFeed && ' Sign-ins and admin actions are still recorded while Anthropic’s Activity Feed is on.'}
        </p>
      </div>
      <div className="flex gap-2 justify-end px-4 py-3 border-t border-[#F2F2F2]">
        <button type="button" onClick={onCancel} disabled={deleting} className={B.secondary}>Cancel</button>
        <button
          type="button"
          onClick={onConfirm}
          disabled={deleting}
          className="inline-flex items-center justify-center gap-1.5 text-[13px] font-medium px-3 py-1.5 rounded-[10px] bg-[#B42318] text-white hover:bg-[#912018] disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {deleting ? 'Deleting...' : 'Delete permanently'}
        </button>
      </div>
    </Modal>
  );
}
