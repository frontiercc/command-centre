// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// Team Coaching: a save that fails says why, so the page can keep the typed note.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { saveCoachingAction } from '@/lib/client/save-coaching-action';

afterEach(() => vi.unstubAllGlobals());

const body = { department: 'Finance', key: 'learn_from', note: 'Paired up' };
const answer = (status: number, text: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(text, { status })));

describe('saveCoachingAction', () => {
  it('returns nothing when it saved, and sends what was typed', async () => {
    answer(200, '{"ok":true}');
    expect(await saveCoachingAction('/api/pulse/coaching/actions', 'done', body)).toBeNull();
    expect(fetch).toHaveBeenCalledWith('/api/pulse/coaching/actions', expect.objectContaining({ method: 'POST', body: JSON.stringify(body) }));
  });
  it("returns the server's message", async () => {
    answer(409, `{"error":"This action isn't suggested for the team any more. Reload the page."}`);
    expect(await saveCoachingAction('/x', 'done', body)).toBe("This action isn't suggested for the team any more. Reload the page.");
  });
  it('says so when the server gave no message, or could not be reached', async () => {
    answer(502, '<html>');
    expect(await saveCoachingAction('/x', 'undo', { ...body, note: null })).toBe("That didn't save. Try again.");
    expect(fetch).toHaveBeenCalledWith('/x', expect.objectContaining({ method: 'DELETE' }));
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await saveCoachingAction('/x', 'done', body)).toBe("That didn't save. Try again.");
  });
});
