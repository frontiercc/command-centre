// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

/**
 * Whether figures may be shown under what is chosen now (a product view, or a view and a person):
 * only once they were read for it. Until then the figures held are another choice's.
 */
export function figuresState<K extends string>(chosen: K, loadedFor: K | null, failedFor: K | null): 'ready' | 'loading' | 'failed' {
  if (loadedFor === chosen) return 'ready';
  return failedFor === chosen ? 'failed' : 'loading';
}

/** Numbers requests as they start; each gets a check that is true only while it is the newest. */
export function latestOnly(): () => () => boolean {
  let newest = 0;
  return () => {
    const mine = ++newest;
    return () => mine === newest;
  };
}
