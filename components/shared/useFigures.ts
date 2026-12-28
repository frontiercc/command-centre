// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

'use client';

import { useCallback, useState } from 'react';
import { figuresState, latestOnly } from '@/components/shared/figures-state';

export interface FiguresRequest {
  /** False once a newer request has started: this answer is then ignored. */
  current: () => boolean;
  ready: () => void;
  failed: () => void;
}

/**
 * One set of figures on a page that follows a choice, such as the product switch. Returns whether
 * the figures held are for `chosen`, and `begin`, called as each request for them starts. Use one
 * for each set of figures.
 */
export function useFigures(chosen: string): ['ready' | 'loading' | 'failed', (askedFor: string) => FiguresRequest] {
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [start] = useState(latestOnly);
  const begin = useCallback((askedFor: string): FiguresRequest => {
    const current = start();
    setFailedFor(null);
    return {
      current,
      ready: () => setLoadedFor(askedFor),
      failed: () => { setLoadedFor(null); setFailedFor(askedFor); },
    };
  }, [start]);
  return [figuresState(chosen, loadedFor, failedFor), begin];
}
