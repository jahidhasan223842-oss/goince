'use strict';
// Worker self-recycle (fix/process-fix3): cPanel still showed
// 87/100 after the thread cuts in PR #232. Why: the host
// (LiteSpeed/lsnode on CloudLinux) keeps every worker it spawned
// alive indefinitely, and LiteSpeed does NOT honour Passenger
// pool directives (PassengerMaxPoolSize / MinInstances /
// MaxInstancesPerApp are not among the Passenger settings
// LiteSpeed supports), so there is no .htaccess knob to cap the
// worker count from the account. Old workers also keep the
// extra threads they picked up along the way (e.g. sharp/libvips
// after one image conversion: 7 -> 14 threads, held while idle).
//
// The lever the app itself has: a worker that is idle, old, or
// has served many requests exits gracefully; the host respawns a
// fresh, lean worker on the next request (PM2 does the same).
// Sessions live in MySQL and shop state is in the DB, so a
// recycle logs nobody out and empties no cart. NOT used by the
// chat service: it holds in-memory call/typing/visitor state.
//
// Safety rails:
//   * production only (a plain `node server.js` dev run must not
//     vanish under the developer), unless explicitly enabled;
//   * never while a request is in flight or a tracked helper
//     child (video generation) is running;
//   * minimum age, so a fresh worker can never recycle-loop;
//   * per-worker jitter, so all workers never exit together;
//   * graceful server.close() + closeIdleConnections(), with a
//     hard-exit fallback so a stuck socket cannot pin the worker.
// Owner/host can tune or disable via env (cPanel Node app vars):
//   GOINCE_WORKER_RECYCLE=off            disable entirely
//   GOINCE_WORKER_IDLE_MINUTES=15        idle minutes before exit
//   GOINCE_WORKER_MAX_REQUESTS=2000      requests before exit
//   GOINCE_WORKER_MAX_LIFETIME_HOURS=4   max worker age

function numEnv(env, name, fallback) {
  const v = Number(env && env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function createWorkerRecycler(opts) {
  const o = opts || {};
  const env = o.env || process.env;
  const now = o.now || (() => Date.now());
  const exitFn = o.exitFn || ((code) => process.exit(code));
  const log = o.log || ((m) => console.log(m));
  const canRecycle = o.canRecycle || (() => true);
  const random = o.random || Math.random;

  const enabled = o.enabled != null ? !!o.enabled
    : (String(env.GOINCE_WORKER_RECYCLE || '').toLowerCase() !== 'off'
      && env.NODE_ENV === 'production');

  // Jitter spreads exits: idle +0..5min, lifetime +0..60min.
  const idleMs = (o.idleMs != null ? o.idleMs
    : numEnv(env, 'GOINCE_WORKER_IDLE_MINUTES', 15) * 60000)
    + Math.floor(random() * 5 * 60000);
  const maxRequests = o.maxRequests != null ? o.maxRequests
    : numEnv(env, 'GOINCE_WORKER_MAX_REQUESTS', 2000);
  const maxLifetimeMs = (o.maxLifetimeMs != null ? o.maxLifetimeMs
    : numEnv(env, 'GOINCE_WORKER_MAX_LIFETIME_HOURS', 4) * 3600000)
    + Math.floor(random() * 60 * 60000);
  const minAgeMs = o.minAgeMs != null ? o.minAgeMs : 5 * 60000;
  const checkMs = o.checkMs != null ? o.checkMs : 30000;
  const forceExitMs = o.forceExitMs != null ? o.forceExitMs : 10000;

  const startedAt = now();
  let lastActivityAt = startedAt;
  let inFlight = 0;
  let requests = 0;
  let recycling = false;
  let timer = null;
  let server = null;

  function state() {
    return {
      enabled, inFlight, requests, recycling,
      ageMs: now() - startedAt,
      idleMs: now() - lastActivityAt,
      idleLimitMs: idleMs, maxRequests, maxLifetimeMs,
    };
  }

  function recycleReason() {
    if (!enabled || recycling) return null;
    const t = now();
    if (t - startedAt < minAgeMs) return null;
    if (inFlight > 0) return null;
    let allowed = false;
    try { allowed = !!canRecycle(); } catch (e) { allowed = false; }
    if (!allowed) return null;
    if (t - lastActivityAt >= idleMs) return 'idle';
    if (requests >= maxRequests) return 'max-requests';
    if (t - startedAt >= maxLifetimeMs) return 'max-lifetime';
    return null;
  }

  function recycle(reason) {
    if (recycling) return false;
    recycling = true;
    log('[worker-recycle] exiting worker pid=' + process.pid
      + ' reason=' + reason + ' requests=' + requests
      + ' ageMin=' + Math.round((now() - startedAt) / 60000)
      + ' — host respawns a fresh worker on next request');
    let exited = false;
    const exitOnce = () => { if (!exited) { exited = true; exitFn(0); } };
    const force = setTimeout(exitOnce, forceExitMs);
    if (force.unref) force.unref();
    if (server && typeof server.close === 'function') {
      try {
        server.close(exitOnce);
        if (typeof server.closeIdleConnections === 'function') {
          server.closeIdleConnections();
        }
      } catch (e) { exitOnce(); }
    } else {
      exitOnce();
    }
    return true;
  }

  function check() {
    const reason = recycleReason();
    if (reason) recycle(reason);
    return reason;
  }

  // Attach to the http.Server: count requests without touching
  // Express routing. finish and close both fire for a response;
  // the once-guard keeps the count exact.
  function attach(srv) {
    server = srv;
    if (!enabled) return api;
    srv.on('request', (req, res) => {
      inFlight++;
      requests++;
      lastActivityAt = now();
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        inFlight = Math.max(0, inFlight - 1);
        lastActivityAt = now();
      };
      res.once('finish', finish);
      res.once('close', finish);
    });
    timer = setInterval(check, checkMs);
    if (timer.unref) timer.unref();
    return api;
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  const api = { attach, check, recycle, recycleReason, state, stop };
  return api;
}

module.exports = { createWorkerRecycler };
