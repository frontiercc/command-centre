// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

import { getConfigValue } from '@/lib/config';

async function savedAddress(key: 'digestHubUrl' | 'ssoRedirectBaseUrl'): Promise<string | null> {
  const saved = ((await getConfigValue(key)) ?? '').trim().replace(/\/+$/, '');
  return /^https?:\/\//i.test(saved) && URL.canParse(saved) ? saved : null;
}

function isLocal(address: string): boolean {
  const host = new URL(address).hostname;
  return host === 'localhost' || host.endsWith('.localhost') || host.startsWith('127.') || host === '[::1]';
}

/**
 * The address alert and digest messages link to: the saved Hub URL, else the saved single sign-on
 * address. A Hub URL on localhost gives way to a sign-on address that is not, because earlier
 * versions filled that value in. Null when neither is saved, and the message then carries no link.
 */
export async function messageHubUrl(): Promise<string | null> {
  const [hub, signOn] = [await savedAddress('digestHubUrl'), await savedAddress('ssoRedirectBaseUrl')];
  if (hub && signOn && isLocal(hub) && !isLocal(signOn)) return signOn;
  return hub ?? signOn;
}
