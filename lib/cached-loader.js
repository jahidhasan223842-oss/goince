// Tiny TTL cache with single-flight for hot read-only data
// (resource fix): the shop's global middleware used to run three
// DB queries (shop_phone, site settings, category menu) on EVERY
// dynamic request — page views, API calls, admin polls, crawlers.
// Settings/menu change rarely and the chat service already caches
// its config for 15 s the same way, so a 10 s cache keeps admin
// changes visible almost immediately while removing ~3 queries
// per request. Concurrent callers share one in-flight load
// (single-flight), so a burst after expiry still costs one load,
// not one per request. A failed load is never cached: the error
// propagates and the next caller retries.
'use strict';

function createCachedLoader(load, ttlMs, opts) {
  const ttl = ttlMs === undefined ? 10000 : ttlMs;
  const now = (opts && opts.now) || Date.now;
  let value;
  let loadedAt = -Infinity;
  let inFlight = null;
  async function get() {
    if (value !== undefined && now() - loadedAt < ttl) return value;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const fresh = await load();
        value = fresh;
        loadedAt = now();
        return fresh;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }
  // Drop the cached value (e.g. admin just saved settings) so the
  // next caller reloads immediately instead of waiting out the TTL.
  get.invalidate = function () { value = undefined; loadedAt = -Infinity; };
  return get;
}

module.exports = { createCachedLoader };
