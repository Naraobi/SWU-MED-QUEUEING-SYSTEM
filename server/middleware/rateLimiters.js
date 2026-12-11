const buckets = new Map();

function clientKey(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function prune(now) {
  if (buckets.size < 5000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now && (!bucket.blockedUntil || bucket.blockedUntil <= now)) {
      buckets.delete(key);
    }
  }
}

function createRequestRateLimiter(limits, message = "Too many requests. Please try again later.") {
  return (req, res, next) => {
    const now = Date.now();
    prune(now);
    const entries = limits.map((limit) => ({
      ...limit,
      key: `${limit.name}:${limit.key(req)}`,
    }));

    for (const entry of entries) {
      const bucket = buckets.get(entry.key);
      if (bucket && bucket.resetAt > now && bucket.count >= entry.max) {
        res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
        return res.status(429).json({ success: false, message });
      }
    }

    for (const entry of entries) {
      let bucket = buckets.get(entry.key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + entry.windowMs };
        buckets.set(entry.key, bucket);
      }
      bucket.count += 1;
    }
    return next();
  };
}

function createFailureRateLimiter({
  limit = 5,
  globalLimit = 20,
  windowMs = 15 * 60 * 1000,
  blockMs = 15 * 60 * 1000,
  dimension = (req) => req.params?.id || req.body?.kiosk_id || req.params?.kioskId || "unknown",
} = {}) {
  return (req, res, next) => {
    const now = Date.now();
    prune(now);
    const ip = clientKey(req);
    const keys = [`pin-ip:${ip}`, `pin-target:${ip}:${dimension(req)}`];
    const global = buckets.get(keys[0]);
    const target = buckets.get(keys[1]);
    const locked = [global, target].find((bucket) => bucket?.blockedUntil > now);
    if (locked) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((locked.blockedUntil - now) / 1000))));
      return res.status(429).json({ success: false, message: "Too many incorrect PIN attempts. Please wait before trying again." });
    }

    res.once("finish", () => {
      if (![401, 403].includes(res.statusCode)) return;
      for (const [index, key] of keys.entries()) {
        let bucket = buckets.get(key);
        if (!bucket || bucket.resetAt <= Date.now()) {
          bucket = { count: 0, resetAt: Date.now() + windowMs };
          buckets.set(key, bucket);
        }
        bucket.count += 1;
        const max = index === 0 ? globalLimit : limit;
        if (bucket.count >= max) bucket.blockedUntil = Date.now() + blockMs;
      }
    });
    return next();
  };
}

module.exports = { createRequestRateLimiter, createFailureRateLimiter };
