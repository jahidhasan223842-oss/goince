// Customer login — progressive lockout ladder
// (fix/customer-login-progressive-lockout, donal 2026-12-03):
//   3 wrong passwords → 2-minute lock; again → 5 minutes;
//   again → 1 hour; again → 24 hours; after the 24-hour lockout
//   expires the ladder starts over at 2 minutes. A successful login
//   resets the counter AND the ladder level to 0. Customer login
//   only — admin login + admin 2FA lockout untouched. This REPLACES
//   the old fixed scheme (PR #90 / Admin Ops I15: 5 attempts /
//   15 minutes, login_lockout_* settings) — those settings are gone.
//
// No live MySQL needed: pure-function unit checks on
// lib/customer-lockout.js + the REAL routes/auth.js POST /login
// driven through Express with a stubbed DB (require-cache
// interception of ../config/db) + direct EJS renders of the login
// page + source checks that the old settings are gone everywhere.
//
// Run:  node scripts/test-customer-login-lockout.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');
const bcrypt = require('bcryptjs');

const read = (p) => fs.readFileSync(p, 'utf8');
const renderFile = util.promisify(ejs.renderFile);
const lockout = require('../lib/customer-lockout');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

(async () => {
  const now = new Date('2026-12-04T12:00:00Z');
  const at = (ms) => new Date(now.getTime() + ms);
  const MIN = 60000;

  // ================= 1 — ladder constants =================
  check('ladder: trigger is 3 wrong passwords, durations are 2m / 5m / 1h / 24h in order',
    lockout.LOCKOUT_MAX_ATTEMPTS === 3 &&
    lockout.LOCKOUT_LADDER_MS.join(',') === [2 * MIN, 5 * MIN, 60 * MIN, 24 * 60 * MIN].join(','));
  check('ladder: lockoutDurationMs per level (2m/5m/1h/24h), out-of-range levels clamp to a real rung',
    lockout.lockoutDurationMs(0) === 2 * MIN && lockout.lockoutDurationMs(1) === 5 * MIN &&
    lockout.lockoutDurationMs(2) === 60 * MIN && lockout.lockoutDurationMs(3) === 24 * 60 * MIN &&
    lockout.lockoutDurationMs(99) === 24 * 60 * MIN && lockout.lockoutDurationMs(-1) === 2 * MIN &&
    lockout.lockoutDurationMs(undefined) === 2 * MIN);
  check('ladder: next level steps up one rung; after the top rung (24h) the stored level marks the cycle done',
    lockout.nextLockoutLevel(0) === 1 && lockout.nextLockoutLevel(2) === 3 &&
    lockout.nextLockoutLevel(3) === lockout.LOCKOUT_CYCLE_DONE &&
    lockout.nextLockoutLevel(4) === lockout.LOCKOUT_CYCLE_DONE &&
    lockout.nextLockoutLevel(99) === lockout.LOCKOUT_CYCLE_DONE &&
    lockout.LOCKOUT_CYCLE_DONE === 4);
  check('ladder: resetLockoutState clears counter, lock and level',
    (() => {
      const r = lockout.resetLockoutState();
      return r.attempts === 0 && r.lockedUntil === null && r.lockoutLevel === 0;
    })());

  // ================= 2 — isAccountLocked =================
  check('locked: no locked_until is not locked; future locked_until reports seconds left (server clock)',
    !lockout.isAccountLocked({ locked_until: null }, now).locked &&
    !lockout.isAccountLocked({}, now).locked &&
    lockout.isAccountLocked({ locked_until: at(107 * 1000) }, now).locked &&
    lockout.isAccountLocked({ locked_until: at(107 * 1000) }, now).secondsLeft === 107);
  check('locked: an expired lock is not locked (1s past counts as free)',
    !lockout.isAccountLocked({ locked_until: at(-1000) }, now).locked);

  // ================= 3 — nextFailedLoginState =================
  check('failures: 1st and 2nd wrong passwords do not lock, counter climbs, level stays',
    (() => {
      const first = lockout.nextFailedLoginState({ failed_login_attempts: 0, lockout_level: 0 }, now);
      const second = lockout.nextFailedLoginState({ failed_login_attempts: 1, lockout_level: 0 }, now);
      return first.attempts === 1 && first.lockedUntil === null && !first.lockedNow && first.lockoutLevel === 0 &&
        second.attempts === 2 && second.lockedUntil === null && !second.lockedNow;
    })());
  check('failures: 3rd wrong password locks for 2 minutes, counter resets to 0, level steps to 1',
    (() => {
      const third = lockout.nextFailedLoginState({ failed_login_attempts: 2, lockout_level: 0 }, now);
      return third.lockedNow && third.attempts === 0 && third.lockoutLevel === 1 &&
        third.lockSeconds === 120 && (third.lockedUntil.getTime() - now.getTime()) === 2 * MIN;
    })());
  check('failures: ladder climbs 5m → 1h → 24h as the level rises (24h trigger stores the cycle-done level)',
    (() => {
      const at1 = lockout.nextFailedLoginState({ failed_login_attempts: 2, lockout_level: 1 }, now);
      const at2 = lockout.nextFailedLoginState({ failed_login_attempts: 2, lockout_level: 2 }, now);
      const at3 = lockout.nextFailedLoginState({ failed_login_attempts: 2, lockout_level: 3, locked_until: at(60 * MIN) }, now);
      return (at1.lockedUntil.getTime() - now.getTime()) === 5 * MIN && at1.lockoutLevel === 2 &&
        (at2.lockedUntil.getTime() - now.getTime()) === 60 * MIN && at2.lockoutLevel === 3 &&
        (at3.lockedUntil.getTime() - now.getTime()) === 24 * 60 * MIN && at3.lockoutLevel === lockout.LOCKOUT_CYCLE_DONE;
    })());
  check('failures: level 3 with an EXPIRED 1-hour lock still locks 24 hours next (no early reset)',
    (() => {
      const third = lockout.nextFailedLoginState(
        { failed_login_attempts: 2, lockout_level: 3, locked_until: at(-60 * MIN) }, now);
      return third.lockedNow && (third.lockedUntil.getTime() - now.getTime()) === 24 * 60 * MIN &&
        third.lockoutLevel === lockout.LOCKOUT_CYCLE_DONE;
    })());
  check('failures: after the 24-hour lockout expires the ladder resets — next 3rd failure locks 2 minutes again',
    (() => {
      // Level 4 (cycle done) stored by the 24h trigger, lock expired an hour ago.
      const third = lockout.nextFailedLoginState(
        { failed_login_attempts: 2, lockout_level: lockout.LOCKOUT_CYCLE_DONE, locked_until: at(-60 * MIN) }, now);
      return third.lockedNow && (third.lockedUntil.getTime() - now.getTime()) === 2 * MIN &&
        third.lockoutLevel === 1 && third.lockSeconds === 120;
    })());
  check('failures: level 3 with a lock still running does NOT reset (still 24h if it ever got here)',
    (() => {
      const third = lockout.nextFailedLoginState(
        { failed_login_attempts: 2, lockout_level: 3, locked_until: at(60 * MIN) }, now);
      return (third.lockedUntil.getTime() - now.getTime()) === 24 * 60 * MIN &&
        third.lockoutLevel === lockout.LOCKOUT_CYCLE_DONE;
    })());

  // ================= 4 — countdown formatting + message =================
  check('countdown: formats as M:SS under an hour, H:MM:SS at an hour or more',
    lockout.formatLockoutCountdown(0) === '0:00' &&
    lockout.formatLockoutCountdown(5) === '0:05' &&
    lockout.formatLockoutCountdown(107) === '1:47' &&
    lockout.formatLockoutCountdown(3599) === '59:59' &&
    lockout.formatLockoutCountdown(3600) === '1:00:00' &&
    lockout.formatLockoutCountdown(3665) === '1:01:05' &&
    lockout.formatLockoutCountdown(86400) === '24:00:00');
  check('message: plain English, e.g. "Too many wrong password attempts. Try again in 1:47."',
    lockout.lockoutMessage(107) === 'Too many wrong password attempts. Try again in 1:47.' &&
    lockout.lockoutMessage(3600) === 'Too many wrong password attempts. Try again in 1:00:00.');

  // ================= 5 — wiring: old fixed scheme is gone =================
  const authJs = read(path.join(__dirname, '..', 'routes', 'auth.js'));
  const adminOpsJs = read(path.join(__dirname, '..', 'lib', 'admin-ops.js'));
  const serverJs = read(path.join(__dirname, '..', 'server.js'));
  const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
  const settingsEjs = read(path.join(__dirname, '..', 'views', 'admin', 'settings.ejs'));
  check('wiring: routes/auth.js uses lib/customer-lockout.js (no settings query, no admin-ops lockout)',
    authJs.includes("require('../lib/customer-lockout')") &&
    !authJs.includes('login_lockout') && !authJs.includes('ADMIN_OPS_DEFAULTS') &&
    authJs.includes('isAccountLocked') && authJs.includes('nextFailedLoginState'));
  check('wiring: login flow writes lockout_level on failure and resets it to 0 on success',
    authJs.includes('failed_login_attempts = ?, locked_until = ?, lockout_level = ?') &&
    authJs.includes('resetLockoutState()'));
  check('wiring: lockout failure passes remaining seconds to the view (render) and to JSON (modal)',
    authJs.includes('lockout.formatLockoutCountdown') &&
    authJs.includes('lockoutSeconds: lockoutSeconds || null') &&
    authJs.includes('json({ ok: false, error: message, lockoutSeconds })'));
  check('wiring: lib/admin-ops.js no longer owns the lockout (helpers + settings keys removed)',
    !adminOpsJs.includes('function lockoutSettings') && !adminOpsJs.includes('function isAccountLocked') &&
    !adminOpsJs.includes('function nextFailedLoginState') && !adminOpsJs.includes('ADMIN_OPS_SETTING_KEYS') &&
    !adminOpsJs.includes('ADMIN_OPS_DEFAULTS'));
  check('wiring: the two old settings are gone from server.js keys, routes/admin.js and the Settings view',
    !serverJs.includes('login_lockout') && !adminJs.includes('login_lockout') &&
    !settingsEjs.includes('login_lockout') && !settingsEjs.includes('Customer Login Lockout') &&
    !settingsEjs.includes('name="login_lockout_max_attempts"'));
  check('wiring: boot migration adds lockout_level (add-if-missing) + schema.sql + sql/admin_ops.sql match',
    serverJs.includes("['lockout_level', 'INT NOT NULL DEFAULT 0']") &&
    read(path.join(__dirname, '..', 'sql', 'schema.sql')).includes('lockout_level INT NOT NULL DEFAULT 0') &&
    read(path.join(__dirname, '..', 'sql', 'admin_ops.sql')).includes('ADD COLUMN lockout_level INT NOT NULL DEFAULT 0'));

  // ================= 6 — login page render =================
  const loginPath = path.join(__dirname, '..', 'views', 'auth', 'login.ejs');
  const pageLocals = {
    siteName: 'Goince', siteSettings: {}, cartCount: 0, search: '',
    menuCategories: [], assetUrl: (p) => p, csrfToken: 'tok123', userName: '', shopPhone: '01814697896',
  };
  try {
    const lockedHtml = await renderFile(loginPath, Object.assign({}, pageLocals, {
      error: 'Too many wrong password attempts. Try again in 1:47.',
      lockoutSeconds: 107, lockoutCountdown: '1:47',
    }));
    check('render locked: countdown element with server seconds + formatted time, form disabled, ticker present',
      lockedHtml.includes('id="lockout-countdown"') &&
      lockedHtml.includes('data-lockout-seconds="107"') &&
      lockedHtml.includes('>1:47<') &&
      lockedHtml.includes('name="email" required disabled') &&
      lockedHtml.includes('type="submit" class="btn-primary" disabled') &&
      lockedHtml.includes('setInterval'));
    const openHtml = await renderFile(loginPath, Object.assign({}, pageLocals, {
      error: null, lockoutSeconds: null, lockoutCountdown: null,
    }));
    check('render unlocked: no page countdown, form enabled',
      !openHtml.includes('id="lockout-countdown"') &&
      !openHtml.includes('name="email" required disabled') &&
      !openHtml.includes('type="submit" class="btn-primary" disabled'));
    // Reset-password path renders auth/login with NO lockout locals
    // at all — the view must not throw (typeof guard).
    const legacyHtml = await renderFile(loginPath, Object.assign({}, pageLocals, {
      error: null, message: 'Password changed successfully! You can now login.',
    }));
    check('render legacy: auth/login still renders without lockout locals (reset-password path)',
      legacyHtml.includes('Password changed successfully'));
  } catch (e) { check('render: login page', false, e.message); }

  // ================= 7 — modal surface =================
  const headerEjs = read(path.join(__dirname, '..', 'views', 'partials', 'header.ejs'));
  const modalJs = read(path.join(__dirname, '..', 'public', 'js', 'account-modal.js'));
  check('modal: header login pane has a hidden lockout countdown element',
    headerEjs.includes('id="account-modal-login-countdown"') &&
    headerEjs.includes('account-modal-countdown'));
  check('modal: account-modal.js ticks lockoutSeconds down, disables the form until zero, re-enables at zero',
    modalJs.includes('lockoutSeconds') && modalJs.includes('startLoginLockout') &&
    modalJs.includes('setInterval') && modalJs.includes('You can try again now.'));

  // ================= 8 — route-level: POST /login on a stubbed DB =================
  // The real router, with ../config/db swapped for a fake in the
  // require cache BEFORE the router loads. The fake user row is
  // mutable, so a whole ladder walk (lock → expire → lock → …)
  // plays out exactly like the live flow.
  const dbPath = require.resolve('../config/db');
  const state = {
    user: {
      id: 7, name: 'Test Customer', email: 'test@example.com',
      password: bcrypt.hashSync('right-password', 4),
      phone: null, address: null, photo_url: null, is_blocked: 0,
      failed_login_attempts: 0, locked_until: null, lockout_level: 0,
    },
    updates: [],
  };
  const fakeDb = {
    async query(sql, params) {
      if (/FROM users WHERE email/.test(sql)) {
        const hit = state.user && params[0] === state.user.email;
        return [hit ? [{ ...state.user }] : []];
      }
      if (/UPDATE users SET failed_login_attempts/.test(sql)) {
        const [attempts, lockedUntil, level, id] = params || [];
        state.updates.push({ attempts, lockedUntil, level, id });
        Object.assign(state.user, { failed_login_attempts: attempts, locked_until: lockedUntil, lockout_level: level });
        return [{ affectedRows: 1 }];
      }
      throw new Error('fakeDb: no handler for: ' + String(sql).slice(0, 120));
    },
  };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
  let authRouter;
  try {
    authRouter = require('../routes/auth');
  } catch (e) {
    check('route: routes/auth.js loads with a stubbed DB', false, e.message);
  }
  function postLogin({ email, password, ajax }) {
    return new Promise((resolve, reject) => {
      const session = { cookie: {}, regenerate: (cb) => cb(null) };
      const req = {
        method: 'POST', url: '/login',
        body: { email, password },
        session, xhr: !!ajax,
        get: (h) => (ajax && String(h).toLowerCase() === 'x-requested-with' ? 'XMLHttpRequest' : undefined),
      };
      let settled = false;
      const done = (out) => { if (!settled) { settled = true; resolve(out); } };
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { done({ via: 'json', status: this.statusCode, body }); },
        render(view, locals) { done({ via: 'render', view, locals }); },
        redirect(to) { done({ via: 'redirect', to, session }); },
      };
      try {
        authRouter.handle(req, res, (err) => {
          if (err) reject(err);
          else done({ via: 'next' });
        });
      } catch (e) { reject(e); }
    });
  }
  const resetState = (patch) => {
    Object.assign(state.user, {
      failed_login_attempts: 0, locked_until: null, lockout_level: 0, is_blocked: 0,
    }, patch || {});
    state.updates = [];
  };
  const expireLock = () => { state.user.locked_until = new Date(Date.now() - 1000); };
  const wrongThrice = async (ajax) => {
    let last;
    for (let i = 0; i < 3; i++) last = await postLogin({ email: 'test@example.com', password: 'wrong-password', ajax });
    return last;
  };
  const inRange = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;

  if (authRouter) {
    // 8a — three wrong passwords lock for 2 minutes (render path).
    resetState();
    const third = await wrongThrice(false);
    check('route: 3rd wrong password → 423 lockout page with 2:00 message + 120s countdown',
      third.via === 'render' && third.locals.error === 'Too many wrong password attempts. Try again in 2:00.' &&
      third.locals.lockoutSeconds === 120 && third.locals.lockoutCountdown === '2:00');
    check('route: after the 2-minute lock the row has attempts 0, locked_until ~+2m, level 1',
      state.user.failed_login_attempts === 0 && state.user.lockout_level === 1 &&
      state.user.locked_until && inRange(state.user.locked_until.getTime() - Date.now(), 110000, 120000));

    // 8b — correct password while locked still fails (server-side).
    const updatesBefore = state.updates.length;
    const whileLocked = await postLogin({ email: 'test@example.com', password: 'right-password' });
    check('route: correct password while locked still fails (423) and does not reset the counter',
      whileLocked.via === 'render' && String(whileLocked.locals.error).startsWith('Too many wrong password attempts.') &&
      inRange(whileLocked.locals.lockoutSeconds, 110, 120) &&
      state.updates.length === updatesBefore && state.user.lockout_level === 1);

    // 8c — AJAX (modal) lockout carries lockoutSeconds in the JSON.
    resetState();
    const ajaxThird = await wrongThrice(true);
    check('route AJAX: 3rd wrong password → 423 JSON { ok:false, error, lockoutSeconds: 120 }',
      ajaxThird.via === 'json' && ajaxThird.status === 423 && ajaxThird.body.ok === false &&
      ajaxThird.body.lockoutSeconds === 120 &&
      ajaxThird.body.error === 'Too many wrong password attempts. Try again in 2:00.');

    // 8d — ladder walk: expiry → 3 failures → 5m → 1h → 24h → reset to 2m.
    resetState();
    await wrongThrice(false); // → 2m, level 1
    expireLock();
    const five = await wrongThrice(false);
    const fiveOk = five.locals.lockoutSeconds === 300 && state.user.lockout_level === 2 &&
      inRange(state.user.locked_until.getTime() - Date.now(), 290000, 300000);
    expireLock();
    const hour = await wrongThrice(false);
    const hourOk = hour.locals.lockoutSeconds === 3600 && state.user.lockout_level === 3 &&
      inRange(state.user.locked_until.getTime() - Date.now(), 3590000, 3600000);
    expireLock();
    const day = await wrongThrice(false);
    const dayOk = day.locals.lockoutSeconds === 86400 && state.user.lockout_level === lockout.LOCKOUT_CYCLE_DONE &&
      inRange(state.user.locked_until.getTime() - Date.now(), 86390000, 86400000) &&
      day.locals.error === 'Too many wrong password attempts. Try again in 24:00:00.';
    expireLock();
    const again = await wrongThrice(false);
    const againOk = again.locals.lockoutSeconds === 120 && state.user.lockout_level === 1;
    check('route ladder: after expiry the next rounds lock 5m, then 1h, then 24h',
      fiveOk && hourOk && dayOk, JSON.stringify({ fiveOk, hourOk, dayOk }));
    check('route ladder: after the 24-hour lockout expires the next round locks 2 minutes again',
      againOk);

    // 8e — success resets counter AND level.
    resetState({ failed_login_attempts: 2, lockout_level: 2 });
    const ok = await postLogin({ email: 'test@example.com', password: 'right-password' });
    check('route: successful login resets attempts + level to 0, clears the lock, signs in',
      ok.via === 'redirect' && ok.to === '/' && ok.session.userId === 7 &&
      state.user.failed_login_attempts === 0 && state.user.lockout_level === 0 &&
      state.user.locked_until === null);

    // 8f — unknown email fails generically, no lockout state touched.
    resetState();
    const updatesBeforeUnknown = state.updates.length;
    const unknown = await postLogin({ email: 'nobody@example.com', password: 'wrong-password' });
    check('route: non-existent email fails as before (401, generic) with no lockout bookkeeping',
      unknown.via === 'render' && String(unknown.locals.error) === 'Incorrect email or password.' &&
      state.updates.length === updatesBeforeUnknown);

    // 8g — GET /login renders with no lockout.
    await new Promise((resolve) => {
      const req = { method: 'GET', url: '/login', session: {}, xhr: false, get: () => undefined };
      const res = {
        status() { return this; },
        json() { resolve(); },
        render(view, locals) {
          check('route GET /login: renders with lockoutSeconds null (no countdown on first load)',
            view === 'auth/login' && locals.lockoutSeconds === null);
          resolve();
        },
        redirect() { resolve(); },
      };
      authRouter.handle(req, res, () => resolve());
    });
  }

  console.log(`\nCustomer login lockout checks: ${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
