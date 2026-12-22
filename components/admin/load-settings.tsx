// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

// Loading what an admin form edits. A form that opens on defaults because its settings did not
// load would save those defaults over the real ones, so a page shows LoadFailed instead.
import { Notice, B } from '@/components/precision/ui';

/** GET as JSON. Throws on an error answer, so one is never read as empty settings. */
export async function getJson<T = Record<string, unknown>>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return await res.json() as T;
}

/** In place of a form whose settings did not load. */
export function LoadFailed({ onRetry, retrying = false, title = 'Your settings could not be loaded.' }: {
  onRetry: () => void; retrying?: boolean; title?: string;
}) {
  return (
    <div role="alert">
      <Notice
        tone="error"
        title={title}
        action={<button type="button" onClick={onRetry} disabled={retrying} className={B.secondary}>{retrying ? 'Loading...' : 'Try again'}</button>}
      >
        Nothing has been changed.
      </Notice>
    </div>
  );
}
