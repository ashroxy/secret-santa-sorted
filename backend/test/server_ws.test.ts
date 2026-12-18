import type { AddressInfo } from 'node:net';
import { generateParticipantKeys } from '@sss/core';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { MemoryRepository } from '../src/repository.js';
import { createServerApp } from '../src/server.js';

describe('Live HTTP + WebSocket Server Integration', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('pushes STATE_CHANGED over WebSocket on mutations, enforces 64kb limit, and sets security headers', async () => {
    const { httpServer, wss } = createServerApp(new MemoryRepository(), false);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    const baseHttp = `http://127.0.0.1:${port}`;
    const baseWs = `ws://127.0.0.1:${port}/ws`;

    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          wss.close(() => httpServer.close(() => resolve()));
        })
    );

    // 1. Security headers on /health
    const health = await fetch(`${baseHttp}/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(health.headers.get('x-frame-options')).toBe('DENY');
    expect(health.headers.get('cache-control')).toBe('no-store');
    expect(health.headers.get('x-powered-by')).toBeNull();

    // 2. 413 Payload Too Large on >64kb JSON
    const huge = await fetch(`${baseHttp}/groups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'X'.repeat(70_000), budget: '₹500' }),
    });
    expect(huge.status).toBe(413);

    // 3. Create group and verify WebSocket rejects missing groupId with 1008
    const createRes = await fetch(`${baseHttp}/groups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'WS Live Test', budget: '₹500' }),
    });
    expect(createRes.status).toBe(201);
    const { groupId, inviteToken } = (await createRes.json()) as {
      groupId: string;
      inviteToken: string;
    };

    const badWsCode = await new Promise<number>((resolve) => {
      const s = new WebSocket(baseWs);
      s.on('close', (code) => resolve(code));
    });
    expect(badWsCode).toBe(1008);

    // 4. Connect subscribed WebSocket and verify real-time push on join
    const ws = new WebSocket(`${baseWs}?groupId=${encodeURIComponent(groupId)}`);
    await new Promise<void>((resolve) => ws.on('open', () => resolve()));
    const nextMsg = new Promise<{ type: string; groupId: string }>((resolve) => {
      ws.once('message', (data) => resolve(JSON.parse(data.toString())));
    });

    const keys = await generateParticipantKeys();
    const joinRes = await fetch(`${baseHttp}/groups/${groupId}/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        inviteToken,
        displayName: 'Alice',
        wishlist: 'Matcha',
        encPublicKey: keys.encPublicKeySpki,
        signPublicKey: keys.signPublicKeySpki,
      }),
    });
    expect(joinRes.status).toBe(201);

    const event = await nextMsg;
    expect(event).toEqual({ type: 'STATE_CHANGED', groupId });
    ws.close();
  });
});
