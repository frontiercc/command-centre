// Copyright 2026 Lee James
// SPDX-License-Identifier: Apache-2.0

// A storage service that accepts the connection and never answers must fail the
// upload. It used to hang for good, and every scheduled job after it.
import { createServer, type Server, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { S3Provider } from '@/lib/archive/providers/s3';

let server: Server;
const sockets: Socket[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  sockets.forEach(s => s.destroy());
  await new Promise(r => server.close(r));
});

describe('S3 archive uploads', () => {
  it('a stalled upload fails', async () => {
    server = createServer(s => { sockets.push(s); s.on('error', () => {}); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    vi.stubEnv('AWS_ENDPOINT_URL_S3', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const provider = new S3Provider({ provider: 's3', bucket: 'b', region: 'eu-west-2', accessKeyId: 'a', secretAccessKey: 's' }, { connectionTimeout: 200, requestTimeout: 200 });
    await expect(provider.upload('k', Buffer.from('x'))).rejects.toThrow(/tim(e|ed) ?out|TimeoutError/i);
    expect(sockets.length).toBeGreaterThan(0);
  }, 20_000);
});
