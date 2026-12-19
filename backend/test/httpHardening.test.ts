import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRepository } from '../src/repository.js';
import { createServerApp } from '../src/server.js';

describe('HTTP hardening middleware', () => {
  let closeFn: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeFn) {
      await closeFn();
      closeFn = null;
    }
  });

  async function start() {
    const { httpServer, wss } = createServerApp(new MemoryRepository(), false);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = (httpServer.address() as AddressInfo).port;
    closeFn = () =>
      new Promise<void>((resolve) => {
        wss.close(() => httpServer.close(() => resolve()));
      });
    return `http://127.0.0.1:${port}`;
  }

  it('sets security headers and sanitizes x-request-id', async () => {
    const base = await start();

    const r1 = await fetch(`${base}/health`);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r1.headers.get('x-frame-options')).toBe('DENY');
    expect(r1.headers.get('cache-control')).toBe('no-store');
    expect(r1.headers.get('x-request-id')).toBeTruthy();

    const r2 = await fetch(`${base}/health`, {
      headers: { 'x-request-id': 'trace_abc-123.ok' },
    });
    expect(r2.headers.get('x-request-id')).toBe('trace_abc-123.ok');

    const bad = 'bad id with spaces; DROP TABLE';
    const r3 = await fetch(`${base}/health`, {
      headers: { 'x-request-id': bad },
    });
    expect(r3.headers.get('x-request-id')).not.toBe(bad);
  });

  it('returns 400 instead of 500 for non-string createGroup fields', async () => {
    const base = await start();
    const res = await fetch(`${base}/groups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bad Types', budget: 500 }),
    });
    expect(res.status).toBe(400);
  });

  it('enforces mutation rate limit with 429 and retry-after', async () => {
    const base = await start();
    const statuses: number[] = [];
    let retryAfter: string | null = null;

    for (let i = 0; i < 31; i += 1) {
      const res = await fetch(`${base}/groups`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `Group ${i}`, budget: '₹500' }),
      });
      statuses.push(res.status);
      if (res.status === 429) {
        retryAfter = res.headers.get('retry-after');
      }
    }

    expect(statuses.slice(0, 30).every((s) => s === 201)).toBe(true);
    expect(statuses[30]).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThanOrEqual(1);
  });
});
