// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// System page: the support bundle download.
import { useToast } from '@/components/shared/ToastProvider';
import { Panel, B, cx } from '@/components/precision/ui';

export default function SupportPanel() {
  const { showToast } = useToast();

  const handleDownloadBundle = async () => {
    try {
      const res = await fetch('/api/support/bundle');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ccc-support-bundle.zip';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast('Failed to download support bundle', 'error');
    }
  };

  return (
    <Panel title="Support">
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <p className="m-0 flex-1 text-[14px] text-[#4D4D4D] leading-5">
          Downloads a ZIP containing crash logs, error history, and system info for support purposes. Archive credentials are taken out. The crash and error history is included as it was recorded, so read it before you share the file.
        </p>
        <button type="button" onClick={handleDownloadBundle} className={cx(B.secondary, 'shrink-0 self-start sm:self-auto')}>
          Download support bundle
        </button>
      </div>
    </Panel>
  );
}
