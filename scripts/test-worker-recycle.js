// Worker-recycle suite (fix/process-fix3): cPanel still 87/100
// after PR #232 thread cuts. LiteSpeed ignores Passenger pool
// directives, so idle/old shop workers must exit themselves
// and let the host respawn fresh lean ones. Pins:
//  1. UV_THREADPOOL_SIZE default 1 (shop+chat), ecosystem
//     UV=1 + NODE_OPTIONS=--v8-pool-size=1
//  2. recycler: idle / max-requests / max-lifetime reasons
//  3. safety: min age, in-flight request, helper child running,
//     disabled env, non-production default off
//  4. graceful close + exit, force-exit fallback, jitter
//  5. server.js wiring (attach, keepAliveTimeout 2000),
//     chat service NOT recycled (in-memory call state)
'use strict';
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok -', name); }
  else { fail++; console.log('  FAIL -', name, extra || ''); }
}
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const { createWorkerRecycler } = require('../lib/worker-recycle');

// Fake clock harness: now() reads `t`, tests advance it.
function harness(extra) {
  let t = 1000000;
  const exits = [];
  const logs = [];
  const r = createWorkerRecycler(Object.assign({
    enabled: true,
    now: () => t,
    exitFn: (c) => exits.push(c),
    log: (m) => logs.push(m),
    random: () => 0, // no jitter unless a test opts in
    idleMs: 15 * 60000,
    maxRequests: 2000,
    maxLifetimeMs: 4 * 3600000,
    minAgeMs: 5 * 60000,
    checkMs: 60000,
    forceExitMs: 50,
  }, extra || {}));
  return { r, exits, logs, advance: (ms) => { t += ms; } };
}
function fakeServer() {
  const s = new EventEmitter();
  s.closed = false;
  s.idleClosed = false;
  s.close = (cb) => { s.closed = true; if (cb) cb(); };
  s.closeIdleConnections = () => { s.idleClosed = true; };
  return s;
}
function fakeRes() { return new EventEmitter(); }

(async () => {
  // ---- 1. thread defaults ----
  check('uv: shop defaults UV_THREADPOOL_SIZE=1 before dotenv',
    read('server.js').indexOf("process.env.UV_THREADPOOL_SIZE = '1'") >= 0
    && read('server.js').indexOf("process.env.UV_THREADPOOL_SIZE = '1'")
      < read('server.js').indexOf("require('dotenv')"));
  check('uv: chat defaults UV_THREADPOOL_SIZE=1',
    read('chat-service/server.js').includes("process.env.UV_THREADPOOL_SIZE = '1'"));
  check('ecosystem: UV=1 + NODE_OPTIONS --v8-pool-size=1',
    read('ecosystem.config.js').includes("UV_THREADPOOL_SIZE: '1'")
    && read('ecosystem.config.js').includes("NODE_OPTIONS: '--v8-pool-size=1'"));
  check('no fake Passenger pool directives anywhere',
    !read('server.js').includes('PassengerMaxPoolSize')
    && !fs.existsSync(path.join(root, '.htaccess')));

  // ---- 2. reasons ----
  {
    const h = harness();
    h.r.attach(fakeServer());
    h.advance(16 * 60000);
    check('idle: recycles after idle limit', h.r.check() === 'idle');
    check('idle: graceful close then exit 0', h.exits.join() === '0');
    h.r.stop();
  }
  {
    const h = harness({ maxRequests: 3, idleMs: 999 * 60000 });
    const srv = fakeServer();
    h.r.attach(srv);
    for (let i = 0; i < 3; i++) {
      const res = fakeRes();
      srv.emit('request', {}, res);
      res.emit('finish');
    }
    h.advance(6 * 60000);
    check('max-requests: recycles at request cap',
      h.r.state().requests === 3 && h.r.check() === 'max-requests');
    h.r.stop();
  }
  {
    const h = harness({ idleMs: 999 * 60000, maxLifetimeMs: 60 * 60000 });
    h.r.attach(fakeServer());
    h.advance(61 * 60000);
    check('max-lifetime: recycles at age cap', h.r.check() === 'max-lifetime');
    h.r.stop();
  }

  // ---- 3. safety rails ----
  {
    const h = harness();
    h.r.attach(fakeServer());
    h.advance(16 * 60000); // past idle, but minAge is 5m so ok
    const h2 = harness({ minAgeMs: 60 * 60000 });
    h2.r.attach(fakeServer());
    h2.advance(16 * 60000);
    check('min-age: young worker never recycles', h2.r.check() === null);
    h.r.stop(); h2.r.stop();
  }
  {
    const h = harness();
    const srv = fakeServer();
    h.r.attach(srv);
    const res = fakeRes();
    srv.emit('request', {}, res); // in flight, never finishes
    h.advance(60 * 60000);
    check('in-flight: never recycles mid-request', h.r.check() === null);
    res.emit('finish');
    res.emit('close'); // double-fire must not double-count
    check('in-flight: finish+close counted once', h.r.state().inFlight === 0);
    h.advance(16 * 60000);
    check('in-flight: recycles once idle after finish', h.r.check() === 'idle');
    h.r.stop();
  }
  {
    const h = harness({ canRecycle: () => false });
    h.r.attach(fakeServer());
    h.advance(60 * 60000);
    check('helper child running: recycle blocked', h.r.check() === null);
    h.r.stop();
  }
  {
    const off = createWorkerRecycler({
      env: { NODE_ENV: 'production', GOINCE_WORKER_RECYCLE: 'off' },
      exitFn: () => { throw new Error('must not exit'); },
    });
    check('env off: disabled even in production', off.state().enabled === false);
    const dev = createWorkerRecycler({ env: { NODE_ENV: 'development' } });
    check('non-production: disabled by default', dev.state().enabled === false);
    const prod = createWorkerRecycler({ env: { NODE_ENV: 'production' } });
    check('production: enabled by default', prod.state().enabled === true);
    const tuned = createWorkerRecycler({
      env: { NODE_ENV: 'production', GOINCE_WORKER_IDLE_MINUTES: '30' },
      random: () => 0,
    });
    check('env tuning: idle minutes honoured',
      tuned.state().idleLimitMs === 30 * 60000);
  }

  // ---- 4. graceful + jitter ----
  {
    const h = harness();
    const srv = fakeServer();
    h.r.attach(srv);
    h.advance(16 * 60000);
    h.r.check();
    check('graceful: server.close + closeIdleConnections called',
      srv.closed && srv.idleClosed);
    check('graceful: reason logged', h.logs.join(' ').includes('reason=idle'));
    check('graceful: second check does not re-exit', h.r.check() === null
      && h.exits.length === 1);
    h.r.stop();
  }
  {
    // server.close never calls back -> force exit fires.
    const h = harness({ forceExitMs: 20 });
    const srv = fakeServer();
    srv.close = () => { srv.closed = true; };
    h.r.attach(srv);
    h.advance(16 * 60000);
    h.r.check();
    await new Promise((r) => setTimeout(r, 60));
    check('force-exit: stuck close still exits', h.exits.join() === '0');
    h.r.stop();
  }
  {
    const a = harness({ random: () => 0 });
    const b = harness({ random: () => 0.999 });
    check('jitter: workers get different idle limits',
      b.r.state().idleLimitMs > a.r.state().idleLimitMs);
  }

  // ---- 5. wiring ----
  check('wiring: server.js attaches recycler with helper-child guard',
    read('server.js').includes("require('./lib/worker-recycle')")
    && read('server.js').includes('listChildren().length === 0'));
  check('wiring: keepAliveTimeout 2000', read('server.js')
    .includes('server.keepAliveTimeout = 2000'));
  check('wiring: chat service not recycled (in-memory call state)',
    !read('chat-service/server.js').includes('worker-recycle'));
  check('admin card: NODE_OPTIONS hint shown to owner',
    read('views/admin/settings.ejs').includes('--v8-pool-size=1'));

  // Real http server smoke: attach + serve + idle recycle.
  {
    let t = 5000000;
    const exits = [];
    const srv = http.createServer((req, res) => res.end('ok'));
    const r = createWorkerRecycler({
      enabled: true, now: () => t, exitFn: (c) => exits.push(c),
      log: () => {}, random: () => 0, idleMs: 60000,
      minAgeMs: 0, checkMs: 60000, forceExitMs: 50,
    });
    r.attach(srv);
    await new Promise((res) => srv.listen(0, '127.0.0.1', res));
    const port = srv.address().port;
    const body = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: '/' }, (resp) => {
        let d = '';
        resp.on('data', (c) => { d += c; });
        resp.on('end', () => resolve(d));
      }).on('error', reject);
    });
    check('smoke: real request served + counted',
      body === 'ok' && r.state().requests === 1 && r.state().inFlight === 0);
    t += 61000;
    const reason = r.check();
    await new Promise((res) => setTimeout(res, 80)); // close cb is async
    check('smoke: idle recycle closes real server',
      reason === 'idle' && exits.join() === '0');
    r.stop();
  }

  console.log(`\nworker-recycle: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
