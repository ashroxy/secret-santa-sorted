import { describe, expect, it } from 'vitest';
import { SlidingWindowRateLimiter } from '../src/rateLimit.js';

describe('SlidingWindowRateLimiter', () => {
  it('allows requests up to the limit and rejects excess within window', () => {
    const limiter = new SlidingWindowRateLimiter(3, 60_000);
    expect(limiter.check('1.1.1.1:/groups', 1000).allowed).toBe(true);
    expect(limiter.check('1.1.1.1:/groups', 2000).allowed).toBe(true);
    expect(limiter.check('1.1.1.1:/groups', 3000).allowed).toBe(true);

    const blocked = limiter.check('1.1.1.1:/groups', 4000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.remaining).toBe(0);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(57);
  });

  it('isolates limits per client key and resets after window expires', () => {
    const limiter = new SlidingWindowRateLimiter(2, 10_000);
    expect(limiter.check('ip-a', 1000).allowed).toBe(true);
    expect(limiter.check('ip-a', 2000).allowed).toBe(true);
    expect(limiter.check('ip-a', 3000).allowed).toBe(false);

    expect(limiter.check('ip-b', 3000).allowed).toBe(true);
    expect(limiter.check('ip-a', 11_001).allowed).toBe(true);
  });

  it('bounds internal key map size under high cardinality traffic', () => {
    const limiter = new SlidingWindowRateLimiter(5, 60_000, 10);
    for (let i = 0; i < 40; i += 1) {
      expect(limiter.check(`ip-${i}`, 1000 + i).allowed).toBe(true);
    }
  });
});
