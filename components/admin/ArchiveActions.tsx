// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { B, cx } from '@/components/precision/ui';

/** Cloud archive's buttons. Save is there with the archive switched off too, so switching it off can be saved. */
export function ArchiveActions({ archiveEnabled, canTest, testing, saving, testResult, onTest, onSave }: {
  archiveEnabled: boolean;
  canTest: boolean;
  testing: boolean;
  saving: boolean;
  testResult: { ok: boolean; error?: string } | null;
  onTest: () => void;
  onSave: () => void;
}) {
  return (
    <div className="px-4 py-3 border-t border-[#F2F2F2] flex items-center gap-2 flex-wrap">
      {archiveEnabled && (
        <button type="button" onClick={onTest} disabled={testing || !canTest} className={B.secondary}>
          {testing ? 'Testing...' : 'Test connection'}
        </button>
      )}
      <button type="button" onClick={onSave} disabled={saving} className={B.primary}>
        {saving ? 'Saving...' : 'Save archive settings'}
      </button>

      {archiveEnabled && testResult && (
        <span className={cx('text-[13px]', testResult.ok ? 'text-[#1A7F37]' : 'text-[#B42318]')}>
          {testResult.ok ? 'Connection successful' : `Error: ${testResult.error}`}
        </span>
      )}
    </div>
  );
}
