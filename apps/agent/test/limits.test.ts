import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { createLimiter } from '../src/limits.js';

describe('createLimiter', () => {
  it('limits each IP per window and everyone per day', () => {
    let t = Date.parse('2026-12-17T12:00:00Z');
    const limit = createLimiter({ perIp: 2, windowMs: 60_000, daily: 3, now: () => t });
    expect([limit('a'), limit('a'), limit('a')]).toEqual(['ok', 'ok', 'too_many_requests']);
    t += 60_000; // new window for a
    expect(limit('a')).toBe('ok');
    expect(limit('b')).toBe('daily_limit'); // 3 messages already today
    t = Date.parse('2026-12-18T00:00:01Z');
    expect(limit('b')).toBe('ok');
  });
});

describe('limits on the HTTP routes', () => {
  it('answers 429 before calling the model', async () => {
    const limiter = createLimiter({ perIp: 1, windowMs: 60_000, daily: 100 });
    // The model would throw if called: the second request must be refused before it.
    const app = buildApp({ model: 'not-a-real-model', clinicTools: {}, approvalSecret: 's' }, undefined, undefined, limiter);
    limiter('127.0.0.1'); // inject() comes from 127.0.0.1; use up its only message
    const res = await app.inject({
      method: 'POST',
      url: '/chat',
      payload: { messages: [{ id: '1', role: 'user', parts: [{ type: 'text', text: 'oi' }] }] },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({ error: 'too_many_requests' });
    await app.close();
  });
});
