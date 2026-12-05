// Admin login — password lockout: 3 wrong attempts = 5-minute block, repeats
// (donal 2026-12-04: "admin panel e 3 bar vul hole 5 minute login kore dewa
// jabe na. bar bar etai colbe" — 3 wrong passwords in the admin panel, no
// login for 5 minutes, and it keeps repeating every time).
//
// What changed (routes/admin.js, password step ONLY):
//   MAX_LOGIN_ATTEMPTS 5 -> 3, LOCKOUT_DURATION_MS 10 min -> 5 min.
// The mechanism is UNCHANGED: in-memory, keyed by IP address
// (loginAttempts[ip] = { count, lockUntil }); while locked, ANY attempt
// from that IP is refused — even with the CORRECT password — and a
// successful login resets the count. The lock is FIXED 5 minutes and
// REPEATS after expiry (3 more wrong -> another 5 minutes); it is
// explicitly NOT the escalating customer ladder.
// Deliberately NOT touched: the 2FA code step (5 wrong codes = 10-minute
// lockout on the admin row, lib/admin-two-factor.js) and the customer
// login ladder (lib/customer-lockout.js, 2m/5m/1h/24h).
//
// No live MySQL needed: source checks + the REAL admin router driven
// through Express on a stubbed DB (require-cache interception of
// ../config/db, like test-admin-theme-hover.js), with trust proxy on so
// X-Forwarded-For drives req.ip (per-IP checks), and a patched
// Date.now so the 5-minute expiry is testable without waiting.
//
// Run:  node scripts/test-admin-login-lockout.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const bcrypt = require('bcryptjs');

const read = (p) => fs.readFileSync(p, 'utf8');
const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
const twofaJs = read(path.join(__dirname, '..', 'lib', 'admin-two-factor.js'));
const customerLockoutJs = read(path.join(__dirname, '..', 'lib', 'customer-lockout.js'));

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

(async () => {
  // ================= 1 — source: the password-step constants =================
  const maxMatch = adminJs.match(/const MAX_LOGIN_ATTEMPTS = (\d+);/);
  const durMatch = adminJs.match(/const LOCKOUT_DURATION_MS = (\d+) \* 60 \* 1000;/);
  check('source: admin password lockout triggers after 3 wrong attempts',
    maxMatch && Number(maxMatch[1]) === 3, maxMatch && maxMatch[0]);
  check('source: admin password lockout lasts 5 minutes',
    durMatch && Number(durMatch[1]) === 5, durMatch && durMatch[0]);
  check('source: warning names the 5-minute lock (not 10 minutes)',
    adminJs.includes('will lock this account for 5 minutes.')
    && !adminJs.includes('will lock this account for 10 minutes.'));
  check('source: locked message refuses any attempt while locked (no static "try again in N minute(s)" — the page ticks down instead, fix/admin-login-2fa-professional)',
    adminJs.includes('Too many incorrect password attempts. Sign-in is locked for this connection.')
    && !adminJs.includes('Please try again in ${minutesLeft} minute(s).'));
  check('source: header comment is English (no Banglish "bar bhul")',
    !adminJs.includes('bar bhul dile') && adminJs.includes('3 wrong attempts lock this IP for 5 minutes'));
  check('source: mechanism unchanged — in-memory, keyed by IP, success resets the count',
    adminJs.includes('const loginAttempts = {}; // { ip: { count, lockUntil } }')
    && adminJs.includes('loginAttempts[ip]')
    && adminJs.includes('delete loginAttempts[ip]; // reset attempt count after a successful login')
    && adminJs.includes('record.lockUntil = now + LOCKOUT_DURATION_MS;'));

  // ================= 2 — the 2FA code lockout is untouched =================
  const twofa = require('../lib/admin-two-factor');
  check('2FA untouched: 5 wrong codes = 10-minute lockout on the admin row',
    twofa.TWO_FACTOR_MAX_ATTEMPTS === 5 && twofa.TWO_FACTOR_LOCKOUT_MS === 10 * 60 * 1000);
  check('2FA untouched: the 10-minute code lockout is still stated on the page (static line replaced by a ticking countdown in fix/admin-login-2fa-professional — durations unchanged)',
    adminJs.includes('5 wrong codes = 10-minute lockout')
    && read(path.join(__dirname, '..', 'views', 'admin', 'login.ejs')).includes('After 5 wrong codes, sign-in is locked for 10 minutes.')
    && adminJs.includes('wait 10 minutes and try again.'));

  // ================= 3 — the customer ladder is untouched =================
  const customerLockout = require('../lib/customer-lockout');
  check('customer ladder untouched: 3 wrong, first rung 2 minutes (2m/5m/1h/24h)',
    customerLockout.LOCKOUT_MAX_ATTEMPTS === 3
    && customerLockout.lockoutDurationMs(0) === 2 * 60 * 1000
    && customerLockout.lockoutDurationMs(1) === 5 * 60 * 1000
    && customerLockout.lockoutDurationMs(2) === 60 * 60 * 1000
    && customerLockout.lockoutDurationMs(3) === 24 * 60 * 60 * 1000);

  // ================= 4 — E2E: real admin router, stubbed DB =================
  const dbPath = require.resolve('../config/db');
  const hashed = bcrypt.hashSync('correct-password', 4);
  const adminRow = {
    id: 1, email: 'admin@goince.com', password: hashed, role: 'owner', role_id: null,
    photo_url: null, display_name: 'Jahid Hasan', phone: null,
    created_at: new Date('2026-09-19T00:00:00Z'),
  };
  const dbStub = {
    query: async (sql, params) => {
      if (/SELECT \* FROM admins WHERE email/.test(sql)) {
        return params && params[0] === 'admin@goince.com' ? [[{ ...adminRow }]] : [[]];
      }
      if (/SELECT \* FROM admins WHERE id/.test(sql)) return [[{ ...adminRow }]];
      if (/SELECT \* FROM admins ORDER BY id/.test(sql)) return [[{ ...adminRow }]];
      if (/FROM roles WHERE/.test(sql)) return [[]];
      if (/FROM settings/.test(sql)) return [[]];
      return [[]];
    },
  };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: dbStub };

  const CSRF_TOKEN = 'test-csrf-token';
  const { csrfProtection } = require('../lib/csrf');
  const app = express();
  app.set('trust proxy', true); // X-Forwarded-For drives req.ip, so IPs can differ per request
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { csrfToken: CSRF_TOKEN, cookie: {} }; // cookie: {} — completeAdminLogin sets maxAge/expires on it (real express-session does)
    res.locals.siteName = 'Goince';
    res.locals.siteSettings = {};
    res.locals.assetUrl = (p) => p;
    res.locals.csrfToken = CSRF_TOKEN;
    next();
  });
  app.use(csrfProtection);
  app.use('/admin', require('../routes/admin'));

  function postLogin(port, ip, body) {
    const data = Object.entries(body).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    return new Promise((resolve, reject) => {
      const req = http.request({
        method: 'POST', host: '127.0.0.1', port, path: '/admin/login',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(data),
          'X-Forwarded-For': ip,
        },
      }, (res) => {
        const parts = [];
        res.on('data', (c) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location || '', body: Buffer.concat(parts).toString('utf8') }));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }
  const login = (port, ip, password, email) => postLogin(port, ip, {
    _csrf: CSRF_TOKEN, email: email || 'admin@goince.com', password,
  });

  // Fake clock: the lockout reads Date.now(), so the 5-minute expiry is
  // testable by moving the clock instead of waiting.
  const realNow = Date.now;
  let fakeNow = new Date('2026-12-04T12:00:00Z').getTime();
  Date.now = () => fakeNow;

  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  try {
    const IP_A = '203.0.113.10';
    const IP_B = '203.0.113.20';
    const IP_C = '203.0.113.30';
    const IP_D = '203.0.113.40';

    // --- IP-A, first cycle: 1st + 2nd wrong warn, 3rd wrong locks, 4th refused.
    const a1 = await login(port, IP_A, 'wrong-one');
    check('route: 1st wrong password warns "2 more incorrect attempt(s) will lock this account for 5 minutes"',
      a1.status === 200 && a1.body.includes('Incorrect email or password!')
      && a1.body.includes('(2 more incorrect attempt(s) will lock this account for 5 minutes.)'),
      `status=${a1.status}`);
    const a2 = await login(port, IP_A, 'wrong-two');
    check('route: 2nd wrong password warns "1 more incorrect attempt(s) will lock this account for 5 minutes"',
      a2.status === 200 && a2.body.includes('Incorrect email or password!')
      && a2.body.includes('(1 more incorrect attempt(s) will lock this account for 5 minutes.)'),
      `status=${a2.status}`);
    const a3 = await login(port, IP_A, 'wrong-three');
    check('route: 3rd wrong password shows no "more attempts" warning (the lock just started)',
      a3.status === 200 && a3.body.includes('Incorrect email or password!')
      && !a3.body.includes('more incorrect attempt(s)'),
      `status=${a3.status}`);
    const a4 = await login(port, IP_A, 'correct-password');
    check('route: while locked, even the CORRECT password is refused — with a ticking countdown (300s / 5:00), not a static line',
      a4.status === 200 && a4.body.includes('Too many incorrect password attempts. Sign-in is locked for this connection.')
      && a4.body.includes('data-lockout-seconds="300"') && a4.body.includes('>5:00<'),
      `status=${a4.status}`);

    // --- the lock is per-IP, not per-account or global.
    const b1 = await login(port, IP_B, 'correct-password');
    check('route: the lock is per-IP — another IP logs in fine while IP-A is locked',
      b1.status === 302 && b1.location === '/admin/dashboard',
      `status=${b1.status} loc=${b1.location}`);

    // --- the lock expires after 5 minutes and REPEATS (fixed, not escalating).
    fakeNow += 6 * 60 * 1000;
    const a5 = await login(port, IP_A, 'wrong-again-one');
    check('route: after 5 minutes the lock is gone — a wrong password starts a fresh cycle (2 more left)',
      a5.status === 200 && a5.body.includes('Incorrect email or password!')
      && a5.body.includes('(2 more incorrect attempt(s) will lock this account for 5 minutes.)'),
      `status=${a5.status}`);
    await login(port, IP_A, 'wrong-again-two');
    const a7 = await login(port, IP_A, 'wrong-again-three');
    check('route: 3 more wrong passwords lock again (the 5-minute block repeats, it does not escalate)',
      a7.status === 200 && a7.body.includes('Incorrect email or password!')
      && !a7.body.includes('more incorrect attempt(s)'));
    const a8 = await login(port, IP_A, 'correct-password');
    check('route: the repeated lock also refuses the correct password for 5 minutes (ticking 300s / 5:00 countdown)',
      a8.status === 200 && a8.body.includes('Too many incorrect password attempts. Sign-in is locked for this connection.')
      && a8.body.includes('data-lockout-seconds="300"') && a8.body.includes('>5:00<'),
      `status=${a8.status}`);

    // --- a successful login resets the count.
    const c1 = await login(port, IP_C, 'wrong-one');
    const c2 = await login(port, IP_C, 'wrong-two');
    const c3 = await login(port, IP_C, 'correct-password');
    check('route: a correct password before the 3rd wrong logs in (302 to the dashboard)',
      c1.status === 200 && c2.status === 200
      && c3.status === 302 && c3.location === '/admin/dashboard',
      `c3 status=${c3.status} loc=${c3.location}`);
    const c4 = await login(port, IP_C, 'wrong-after-success');
    check('route: after a successful login the count restarts (next wrong shows "2 more" again)',
      c4.status === 200 && c4.body.includes('(2 more incorrect attempt(s) will lock this account for 5 minutes.)'),
      `status=${c4.status}`);

    // --- unknown email also counts toward the IP lock (the block is IP-wide).
    await login(port, IP_D, 'wrong-one', 'nobody@example.com');
    await login(port, IP_D, 'wrong-two', 'nobody@example.com');
    await login(port, IP_D, 'wrong-three', 'nobody@example.com');
    const d4 = await login(port, IP_D, 'correct-password');
    check('route: 3 wrong passwords for an unknown email also lock that IP for 5 minutes (ticking 300s / 5:00 countdown)',
      d4.status === 200 && d4.body.includes('Too many incorrect password attempts. Sign-in is locked for this connection.')
      && d4.body.includes('data-lockout-seconds="300"') && d4.body.includes('>5:00<'),
      `status=${d4.status}`);
  } finally {
    server.close();
    Date.now = realNow;
    delete require.cache[dbPath];
    delete require.cache[require.resolve('../routes/admin')];
  }

  console.log(`\nAdmin login lockout checks: ${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
