/** Sliding-window rate limit, in memory. */
export function rateLimiter(max, windowMs, now = Date.now) {
  const hits = new Map();
  return function allow(key) {
    const t = now();
    const recent = (hits.get(key) || []).filter((x) => t - x < windowMs);
    const ok = recent.length < max;
    if (ok) recent.push(t);
    hits.set(key, recent);
    if (hits.size > 10000) for (const [k, v] of hits) if (t - v.at(-1) >= windowMs) hits.delete(k);
    return ok;
  };
}
