export type LimitResult = 'ok' | 'too_many_requests' | 'daily_limit';

export interface LimitOptions {
  /** Messages one IP may send per window. */
  perIp: number;
  windowMs: number;
  /** Messages all visitors together may send per day (UTC), to protect the LLM quota of a public demo. */
  daily: number;
  now?: () => number;
}

/**
 * Fixed-window limiter for the public demo.
 * shortcut: in memory, so it resets on restart and is per instance; move to Redis/Postgres when running several.
 */
export function createLimiter({ perIp, windowMs, daily, now = Date.now }: LimitOptions) {
  const windows = new Map<string, { start: number; count: number }>();
  let day = '';
  let dayCount = 0;

  return (ip: string): LimitResult => {
    const t = now();
    const today = new Date(t).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      dayCount = 0;
      windows.clear(); // also keeps the map from growing forever
    }
    const w = windows.get(ip);
    if (w && t - w.start < windowMs && w.count >= perIp) return 'too_many_requests';
    if (dayCount >= daily) return 'daily_limit';
    if (!w || t - w.start >= windowMs) windows.set(ip, { start: t, count: 1 });
    else w.count++;
    dayCount++;
    return 'ok';
  };
}

export type Limiter = ReturnType<typeof createLimiter>;
