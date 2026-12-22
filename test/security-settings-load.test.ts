// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Access & Keys when the stored settings do not load: no form to save blanks over them.
import { describe, it, expect, vi, afterEach } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SettingsForms from '@/components/admin/security/SettingsForms';
import { getJson } from '@/components/admin/load-settings';
import { ToastProvider } from '@/components/shared/ToastProvider';

// The test build compiles JSX to React.createElement, which Next does not need in scope.
(globalThis as { React?: typeof React }).React = React;

const page = (config: Record<string, unknown> | null, retrying = false) => renderToStaticMarkup(
  createElement(ToastProvider, null, createElement(SettingsForms, { config, retrying, onRetry: () => {} })));

afterEach(() => { vi.unstubAllGlobals(); });

describe('getJson', () => {
  it('returns the stored settings', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ ssoEnabled: true }));
    expect(await getJson('/api/config')).toEqual({ ssoEnabled: true });
  });
  it('fails on an error answer instead of reading it as empty settings', async () => {
    for (const status of [401, 500, 503]) {
      vi.stubGlobal('fetch', async () => Response.json({ error: 'no' }, { status }));
      await expect(getJson('/api/config')).rejects.toThrow(String(status));
    }
  });
});

describe('SettingsForms', () => {
  it('without the settings, offers only to try again', () => {
    const html = page(null);
    expect(html).toContain('Your settings could not be loaded.');
    expect(html).toContain('Try again');
    expect(html).toContain('role="alert"');
    expect(html).not.toMatch(/<input|<select|Save/);
    expect(page(null, true)).toMatch(/<button[^>]*disabled/);
  });
  it('with them, shows the three forms filled in', () => {
    const html = page({ ssoEnabled: true, ssoIssuerUrl: 'https://login.example.com', bedrockRegion: 'eu-west-2', smtpHost: 'mail.example.com' });
    for (const text of ['Save settings', 'Save SSO', 'https://login.example.com', 'mail.example.com']) expect(html).toContain(text);
    expect(html).not.toContain('could not be loaded');
  });
});
