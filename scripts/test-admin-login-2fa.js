// Admin login + 2FA step, rebuilt to look professional
// (fix/admin-login-2fa-professional, PR #147).
//
// Donal approved this on 2026-12-05: the login page and its 2FA step
// rendered in the SAME plain 320px box — no step indicator, no
// shield/lock mark, no subtitle; the 2FA code was a single plain
// input with placeholder "123456"; lockout feedback was a static
// whole-minute line ("try again in N minute(s)") with no ticking
// countdown; "Forgot Password?" rendered unconditionally, INCLUDING
// during the 2FA step (three links stacked under the 2FA form);
// errors were a bare red text line; and the page had no theme
// toggle, no footer line, no gold accent.
//
// What changed (presentation + honest UX only — NO mechanism change):
//   1. Wider card (~392px) with a gold top edge (#f0a500, the accent
//      the footer band uses), a shield mark, a "Secure sign-in"
//      subtitle. The fixed navy gradient backdrop (PR #112) is
//      untouched.
//   2. The 2FA step is a clear Step 2: a "Step 2 of 2" marker plus
//      "Enter the code from your authenticator app" heading.
//   3. Six separate digit boxes for the 2FA code (type advances,
//      Backspace goes back, paste fills all six) — a JS enhancement
//      over ONE real input named "code", so the POST
//      /admin/login/two-factor contract is unchanged and the no-JS
//      fallback (the single input) keeps working. The backup-code
//      field stays a single input.
//   4. Live ticking countdown (M:SS) while locked — for BOTH the
//      password lockout and the 2FA lockout. The server passes the
//      remaining SECONDS (lockoutSeconds) + pre-formatted
//      lockoutCountdown; the page ticks down and re-enables the form
//      at zero. Durations/thresholds UNCHANGED: 3 wrong passwords =
//      5 min per IP (repeats), 5 wrong codes = 10 min.
//   5. "Forgot Password?" renders ONLY on the password step.
//   6. Errors render in a proper error box (danger border + tinted
//      background), not a bare red line.
//   7. A theme toggle on the login page + a footer line. Both themes
//      read (existing palette only); phone width works.
//
// Verification (the PR #145/#146 lesson — do NOT ship render-only
// checks): this suite renders the login page in BOTH states via the
// app's own EJS, runs the page's inline scripts in jsdom, and
// SIMULATES typing/pasting/backspace in the digit boxes, the backup
// toggle, the countdown ticking down, and the theme toggle — plus
// live-route checks through the real admin router on a stubbed DB.
//
// No live MySQL needed. jsdom is a devDependency (added in PR #146).
//
// Run:  node scripts/test-admin-login-2fa.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const http = require('http');
const express = require('express');
const bcrypt = require('bcryptjs');
const ejs = require('ejs');
const { JSDOM } = require('jsdom');

const renderFile = util.promisify(ejs.renderFile);
const read = (p) => fs.readFileSync(p, 'utf8');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const css = read(path.join(__dirname, '..', 'public', 'css', 'style.css'));
const loginEjs = read(path.join(__dirname, '..', 'views', 'admin', 'login.ejs'));
const adminJs = read(path.join(__dirname, '..', 'routes', 'admin.js'));
const loginPath = path.join(__dirname, '..', 'views', 'admin', 'login.ejs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadPage(html, url) {
  // runScripts: 'dangerously' runs the page's own inline scripts
  // (theme reset + toggle, digit boxes, backup toggle, countdown)
  // exactly as a browser would; external <script src> files are NOT
  // fetched by jsdom by default, which matches a render-only test.
  const dom = new JSDOM(html, { url, runScripts: 'dangerously', pretendToBeVisual: true });
  return dom;
}

async function renderLogin(locals) {
  return renderFile(loginPath, {
    siteName: 'Goince', siteSettings: {}, assetUrl: (p) => p,
    csrfToken: 'test-csrf-token', error: null, message: null,
    twoFactor: false, twoFactorEmail: '', lockoutSeconds: null, lockoutCountdown: null,
    ...locals,
  });
}

function typeInto(doc, box, value) {
  box.value = value;
  box.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true }));
}
function keydown(doc, box, key) {
  box.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key, bubbles: true }));
}
function pasteInto(doc, box, text) {
  const ev = new doc.defaultView.Event('paste', { bubbles: true });
  ev.clipboardData = { getData: () => text };
  box.dispatchEvent(ev);
}

(async () => {
  // ================= 1 — static: the card =================
  check('login card is wider than the old 320px box (~392px)',
    /\.admin-login-box\s*\{[^}]*width:\s*392px/.test(css), 'no 392px width on .admin-login-box');
  check('login card no longer uses the old 320px width',
    !/\.admin-login-box\s*\{[^}]*width:\s*320px/.test(css));
  check('login card has the gold top edge (the #f0a500 accent, same as the footer band)',
    /\.admin-login-box\s*\{[^}]*border-top:\s*3px solid var\(--accent\)/.test(css),
    'no 3px gold top edge on .admin-login-box');
  check('login card cannot overflow a phone screen (max-width calc(100vw - 32px))',
    /\.admin-login-box\s*\{[^}]*max-width:\s*calc\(100vw - 32px\)/.test(css));
  check('login body uses min-height (a taller card never clips on a short phone screen)',
    /\.admin-login-body\s*\{[^}]*min-height:\s*100vh/.test(css));
  check('navy gradient backdrop is UNCHANGED (PR #112 — still the fixed deep navy)',
    /\.admin-login-body\s*\{[^}]*background-image:\s*radial-gradient\(ellipse 640px 300px at 50% -60px, rgba\(240, 165, 0, 0\.20\)[^}]*linear-gradient\(135deg, #1a1a2e 0%, #2c2c4a 100%\)/.test(css));

  // ================= 2 — static: error box + countdown + digits CSS =================
  check('errors render in a real box (danger border + tinted danger background), not a bare red line',
    /\.admin-login-box \.error-msg\s*\{[^}]*border:\s*1px solid rgba\(214, 40, 57, [^}]*background:\s*rgba\(214, 40, 57, [^}]*border-radius:\s*6px/.test(css),
    'no boxed .admin-login-box .error-msg rule');
  check('lockout countdown line carries the danger treatment (same as the customer login)',
    /\.admin-login-box \.lockout-countdown\s*\{[^}]*color:\s*var\(--danger\)[^}]*font-weight:\s*600/.test(css));
  check('digit boxes are a centred row with a gap',
    /\.admin-login-box \.admin-login-2fa-digits\s*\{[^}]*display:\s*flex[^}]*gap:\s*8px[^}]*justify-content:\s*center/.test(css));
  check('digit boxes are large, centred, bold (44x52px, 22px)',
    /\.admin-login-box \.admin-login-2fa-digit\s*\{[^}]*width:\s*44px[^}]*height:\s*52px[^}]*font-size:\s*22px/.test(css));
  check('digit boxes get a gold focus ring (existing accent)',
    /\.admin-login-box \.admin-login-2fa-digit:focus\s*\{[^}]*outline:\s*2px solid var\(--accent\)/.test(css));
  check('step pill is gold with navy text (existing palette)',
    /\.admin-login-step\s*\{[^}]*background:\s*var\(--accent\)[^}]*color:\s*var\(--navy\)/.test(css));
  check('shield mark is a gold circle (existing accent)',
    /\.admin-login-shield\s*\{[^}]*background:\s*var\(--accent\)/.test(css)
    && /\.admin-login-shield\s*\{[^}]*border-radius:\s*50%/.test(css));

  // ================= 3 — static: template structure =================
  check('template has the shield mark (inline SVG, no emoji)',
    loginEjs.includes('class="admin-login-shield"') && loginEjs.includes('<svg viewBox="0 0 24 24"'));
  check('template has the "Secure sign-in" subtitle on the password step',
    loginEjs.includes('Secure sign-in'));
  check('template has the "Step 2 of 2" marker + authenticator heading on the 2FA step',
    loginEjs.includes('Step 2 of 2') && loginEjs.includes('Enter the code from your authenticator app'));
  check('template has the theme toggle button',
    loginEjs.includes('id="admin-login-theme-toggle"'));
  check('template has the footer line',
    loginEjs.includes('class="admin-login-footer"') && loginEjs.includes('Protected sign-in for Goince administrators.'));
  check('template has the one-time theme-reset script (untouched)',
    loginEjs.includes("goince-theme-whmcs-v1") && loginEjs.includes("localStorage.setItem('goince-theme', 'light')"));
  check('template keeps the 2FA lockout rule line ("After 5 wrong codes, sign-in is locked for 10 minutes.")',
    loginEjs.includes('After 5 wrong codes, sign-in is locked for 10 minutes.'));
  check('template keeps the real single input named "code" (POST contract unchanged)',
    loginEjs.includes('name="code"') && loginEjs.includes('autofocus'));
  check('template keeps the backup-code single input named "backup_code"',
    loginEjs.includes('name="backup_code"'));
  check('template keeps the 2FA form action with ?_csrf= (CSRF unchanged)',
    loginEjs.includes("/admin/login/two-factor<%- typeof csrfToken !== 'undefined' && csrfToken ? '?_csrf=' + csrfToken : '' %>"));
  check('template keeps Remember Me, Show/Hide password, and the logo',
    loginEjs.includes('name="remember_me"') && loginEjs.includes('id="admin-password"')
    && loginEjs.includes('password-toggle-btn') && loginEjs.includes('class="admin-login-logo"'));
  check('"Forgot Password?" is rendered ONLY inside the password step (not unconditionally at the bottom)',
    loginEjs.includes('<a href="/admin/forgot-password">Forgot Password?</a>')
    && !/<% \} %>\s*<p class="switch-link"><a href="\/admin\/forgot-password">/.test(loginEjs));
  check('template renders the countdown line from lockoutSeconds (data-lockout-seconds + M:SS span)',
    loginEjs.includes('data-lockout-seconds="<%= lockoutSeconds %>"')
    && loginEjs.includes('id="lockout-countdown"'));
  check('template disables nothing server-side while locked (JS re-enables at zero; the server still rejects)',
    !loginEjs.includes("disabled") || loginEjs.includes("c.disabled = true"));

  // ================= 4 — static: server passes seconds, mechanism unchanged =================
  check('server: password lockout passes remaining SECONDS (lockoutSeconds) + pre-formatted countdown',
    adminJs.includes('const lockoutSeconds = Math.ceil((record.lockUntil - now) / 1000);')
    && adminJs.includes('lockoutCountdown: formatLockoutCountdown(lockoutSeconds)'));
  check('server: 2FA locked render passes remaining seconds from the row lock-until',
    adminJs.includes("return renderStep('Too many wrong codes — sign-in is locked.', lockoutSeconds);"));
  check('server: 2FA just-triggered lock passes a fresh 10 minutes (600s)',
    adminJs.includes('twofa.TWO_FACTOR_LOCKOUT_MS / 1000'));
  check('server: no static "try again in N minute(s)" line is rendered any more',
    !adminJs.includes('minute(s).') || !adminJs.includes('Please try again in ${minutesLeft}'));
  check('mechanism UNCHANGED: password lockout still 3 wrong = 5 min per IP (repeats)',
    /const MAX_LOGIN_ATTEMPTS = 3;/.test(adminJs) && /const LOCKOUT_DURATION_MS = 5 \* 60 \* 1000;/.test(adminJs));
  const twofa = require('../lib/admin-two-factor');
  check('mechanism UNCHANGED: 2FA code lockout still 5 wrong codes = 10 min',
    twofa.TWO_FACTOR_MAX_ATTEMPTS === 5 && twofa.TWO_FACTOR_LOCKOUT_MS === 10 * 60 * 1000);

  // ================= 5 — jsdom: password step =================
  const pwDom = loadPage(await renderLogin({}), 'http://localhost/admin/login');
  const pwDoc = pwDom.window.document;
  check('password step: "Forgot Password?" is PRESENT',
    !!pwDoc.querySelector('a[href="/admin/forgot-password"]'));
  check('password step: no "Step 2 of 2" marker',
    !pwDoc.body.textContent.includes('Step 2 of 2'));
  check('password step: subtitle reads "Secure sign-in"',
    (pwDoc.querySelector('.admin-login-subtitle') || {}).textContent === 'Secure sign-in');
  check('password step: shield mark, theme toggle and footer line are present',
    !!pwDoc.querySelector('.admin-login-shield') && !!pwDoc.getElementById('admin-login-theme-toggle')
    && !!pwDoc.querySelector('.admin-login-footer'));
  check('password step: no digit boxes, no 2FA form',
    !pwDoc.querySelector('.admin-login-2fa-digit') && !pwDoc.querySelector('form[action^="/admin/login/two-factor"]'));
  check('password step: email + password + Remember Me + Show/Hide are present',
    !!pwDoc.querySelector('input[name="email"]') && !!pwDoc.querySelector('input[name="password"]')
    && !!pwDoc.querySelector('input[name="remember_me"]') && !!pwDoc.querySelector('.password-toggle-btn'));
  check('password step: error renders inside the error box (class error-msg, role alert)',
    (await renderLogin({ error: 'Incorrect email or password!' })).includes('<p class="error-msg" role="alert">Incorrect email or password!</p>'));
  // Theme toggle: light -> dark -> light, and the choice is stored.
  const toggleBtn = pwDoc.getElementById('admin-login-theme-toggle');
  check('theme toggle: starts on light (one-time reset) with label "Dark mode"',
    !!toggleBtn && pwDom.window.document.documentElement.getAttribute('data-theme') === 'light' && toggleBtn.textContent === 'Dark mode');
  if (toggleBtn) toggleBtn.click();
  check('theme toggle: click switches to dark and stores it',
    !!toggleBtn && pwDom.window.document.documentElement.getAttribute('data-theme') === 'dark'
    && toggleBtn.textContent === 'Light mode'
    && pwDom.window.localStorage.getItem('goince-theme') === 'dark');
  if (toggleBtn) toggleBtn.click();
  check('theme toggle: click again switches back to light',
    !!toggleBtn && pwDom.window.document.documentElement.getAttribute('data-theme') === 'light'
    && toggleBtn.textContent === 'Dark mode');
  pwDom.window.close();

  // ================= 6 — jsdom: 2FA step, digit boxes =================
  const faDom = loadPage(await renderLogin({ twoFactor: true, twoFactorEmail: 'admin@goince.com' }), 'http://localhost/admin/login');
  const faDoc = faDom.window.document;
  const faWin = faDom.window;
  check('2FA step: "Forgot Password?" is ABSENT',
    !faDoc.querySelector('a[href="/admin/forgot-password"]'));
  check('2FA step: "Step 2 of 2" marker + authenticator heading are shown',
    (faDoc.querySelector('.admin-login-step') || {}).textContent === 'Step 2 of 2'
    && (faDoc.querySelector('.admin-login-subtitle') || {}).textContent === 'Enter the code from your authenticator app');
  check('2FA step: only two links under the form (backup toggle + back to sign-in)',
    faDoc.querySelectorAll('.admin-login-2fa .switch-link').length === 2);
  check('2FA step: 2FA form action keeps ?_csrf= and the CSRF field',
    (faDoc.querySelector('.admin-login-2fa form') || {}).getAttribute('action') === '/admin/login/two-factor?_csrf=test-csrf-token'
    && !!faDoc.querySelector('.admin-login-2fa input[name="_csrf"]'));
  check('2FA step: six digit boxes are built by JS',
    faDoc.querySelectorAll('.admin-login-2fa-digit').length === 6);
  const realCode = faDoc.querySelector('#two-factor-code-block input[name="code"]');
  const boxes = Array.from(faDoc.querySelectorAll('.admin-login-2fa-digit'));
  check('2FA step: the real "code" input still exists but is hidden by the JS enhancement',
    !!realCode && realCode.hidden === true);
  check('2FA step: first digit box is autofocused',
    faDoc.activeElement === boxes[0]);
  // Typing 1-6 advances box to box and lands in the real input.
  if (boxes.length === 6) {
    '123456'.split('').forEach((d, i) => typeInto(faDoc, boxes[i], d));
    check('digit boxes: typing 1-6 fills the real "code" input with "123456"',
      realCode.value === '123456');
    check('digit boxes: after the 6th digit, focus stays on the last box',
      faDoc.activeElement === boxes[5]);
    // Backspace on an empty box goes back and clears the previous box.
    boxes[5].value = '';
    boxes[5].dispatchEvent(new faWin.Event('input', { bubbles: true }));
    keydown(faDoc, boxes[5], 'Backspace');
    check('digit boxes: Backspace on empty box 6 moves back and clears box 5',
      faDoc.activeElement === boxes[4] && boxes[4].value === '' && realCode.value === '1234');
    // Paste fills all six at once.
    boxes.forEach((b) => { b.value = ''; });
    realCode.value = '';
    pasteInto(faDoc, boxes[0], '654321');
    check('digit boxes: pasting "654321" into box 1 fills all six boxes',
      boxes.map((b) => b.value).join('') === '654321' && realCode.value === '654321');
    check('digit boxes: after paste, focus is on the last box',
      faDoc.activeElement === boxes[5]);
    // Non-digit input is rejected.
    typeInto(faDoc, boxes[0], 'x');
    check('digit boxes: a non-digit is rejected (box stays empty, real input unchanged)',
      boxes[0].value === '' && realCode.value === '54321');
  } else {
    check('digit boxes: typing 1-6 fills the real "code" input with "123456"', false, 'no digit boxes built');
    check('digit boxes: after the 6th digit, focus stays on the last box', false, 'no digit boxes built');
    check('digit boxes: Backspace on empty box 6 moves back and clears box 5', false, 'no digit boxes built');
    check('digit boxes: pasting "654321" into box 1 fills all six boxes', false, 'no digit boxes built');
    check('digit boxes: after paste, focus is on the last box', false, 'no digit boxes built');
    check('digit boxes: a non-digit is rejected (box stays empty, real input unchanged)', false, 'no digit boxes built');
  }
  // Backup toggle still swaps fields.
  const backupLink = faDoc.getElementById('two-factor-backup-link');
  const codeBlock = faDoc.getElementById('two-factor-code-block');
  const backupBlock = faDoc.getElementById('two-factor-backup-block');
  check('backup toggle: starts on the app-code field (backup hidden)',
    codeBlock.hidden === false && backupBlock.hidden === true);
  backupLink.click();
  check('backup toggle: click shows the backup field and hides the code field',
    codeBlock.hidden === true && backupBlock.hidden === false
    && backupLink.textContent === 'Use the authenticator app instead');
  check('backup toggle: backup field is still a single input (no digit boxes there)',
    backupBlock.querySelectorAll('.admin-login-2fa-digit').length === 0
    && !!backupBlock.querySelector('input[name="backup_code"]'));
  backupLink.click();
  check('backup toggle: click again swaps back to the app-code field',
    codeBlock.hidden === false && backupBlock.hidden === true
    && backupLink.textContent === 'Use a backup code instead');
  check('2FA step: the 10-minute lockout rule line is still on the page',
    faDoc.body.textContent.includes('After 5 wrong codes, sign-in is locked for 10 minutes.'));
  faDom.window.close();

  // ================= 7 — jsdom: no-JS fallback =================
  const noJsDom = new JSDOM(await renderLogin({ twoFactor: true, twoFactorEmail: 'admin@goince.com' }),
    { url: 'http://localhost/admin/login', pretendToBeVisual: true });
  const noJsDoc = noJsDom.window.document;
  check('no-JS fallback: no digit boxes are built, the single "code" input stays visible and usable',
    noJsDoc.querySelectorAll('.admin-login-2fa-digit').length === 0
    && !!noJsDoc.querySelector('#two-factor-code-block input[name="code"]')
    && noJsDoc.querySelector('#two-factor-code-block input[name="code"]').hidden === false);
  noJsDom.window.close();

  // ================= 8 — jsdom: countdown ticks (password step) =================
  const cdDom = loadPage(await renderLogin({
    error: 'Too many incorrect password attempts. Sign-in is locked for this connection.',
    lockoutSeconds: 125, lockoutCountdown: '2:05',
  }), 'http://localhost/admin/login');
  const cdDoc = cdDom.window.document;
  const cdBox = cdDoc.querySelector('.lockout-countdown');
  const cdSpan = cdDoc.getElementById('lockout-countdown');
  const cdForm = cdDoc.querySelector('.admin-login-box form');
  check('countdown (password): renders from the server seconds (data-lockout-seconds=125, shows 2:05)',
    cdBox && cdBox.getAttribute('data-lockout-seconds') === '125' && cdSpan.textContent === '2:05');
  check('countdown (password): the form is disabled while locked',
    cdForm && Array.from(cdForm.querySelectorAll('input, button')).every((c) => c.disabled));
  check('countdown (password): no static "minute(s)" text anywhere on the page',
    !cdDoc.body.textContent.includes('minute(s)'));
  await sleep(1200);
  check('countdown (password): ticks down live (2:05 -> 2:04 after ~1s)',
    !!cdSpan && cdSpan.textContent === '2:04', cdSpan ? `shows "${cdSpan.textContent}"` : 'no countdown element');
  cdDom.window.close();

  // Countdown reaches zero: form usable again.
  const zeroDom = loadPage(await renderLogin({
    error: 'Too many incorrect password attempts. Sign-in is locked for this connection.',
    lockoutSeconds: 3, lockoutCountdown: '0:03',
  }), 'http://localhost/admin/login');
  const zeroDoc = zeroDom.window.document;
  const zeroBox = zeroDoc.querySelector('.lockout-countdown');
  const zeroForm = zeroDoc.querySelector('.admin-login-box form');
  check('countdown (zero): form starts disabled with 3 seconds left',
    zeroForm && Array.from(zeroForm.querySelectorAll('input, button')).every((c) => c.disabled));
  await sleep(3600);
  check('countdown (zero): at zero it reads "You can try again now."',
    !!zeroBox && zeroBox.textContent === 'You can try again now.', zeroBox ? `shows "${zeroBox.textContent}"` : 'no countdown element');
  check('countdown (zero): at zero the form is re-enabled',
    zeroForm && Array.from(zeroForm.querySelectorAll('input, button')).every((c) => !c.disabled));
  zeroDom.window.close();

  // ================= 9 — jsdom: countdown ticks (2FA step) =================
  const faCdDom = loadPage(await renderLogin({
    twoFactor: true, twoFactorEmail: 'admin@goince.com',
    error: 'Too many wrong codes — sign-in is locked.',
    lockoutSeconds: 65, lockoutCountdown: '1:05',
  }), 'http://localhost/admin/login');
  const faCdDoc = faCdDom.window.document;
  const faCdSpan = faCdDoc.getElementById('lockout-countdown');
  const faCdForm = faCdDoc.querySelector('.admin-login-box form');
  const faCdBox = faCdDoc.querySelector('.lockout-countdown');
  check('countdown (2FA): renders on the 2FA step too (65s, shows 1:05)',
    !!faCdSpan && faCdSpan.textContent === '1:05'
    && !!faCdBox && faCdBox.getAttribute('data-lockout-seconds') === '65');
  check('countdown (2FA): the 2FA form is disabled while locked',
    faCdForm && Array.from(faCdForm.querySelectorAll('input, button')).every((c) => c.disabled));
  await sleep(1200);
  check('countdown (2FA): ticks down live (1:05 -> 1:04 after ~1s)',
    !!faCdSpan && faCdSpan.textContent === '1:04', faCdSpan ? `shows "${faCdSpan.textContent}"` : 'no countdown element');
  faCdDom.window.close();

  // ================= 10 — live route: real router, stubbed DB =================
  const dbPath = require.resolve('../config/db');
  const hashed = bcrypt.hashSync('correct-password', 4);
  const plainRow = {
    id: 1, email: 'admin@goince.com', password: hashed, role: 'owner', role_id: null,
    photo_url: null, display_name: 'Jahid Hasan', phone: null,
    created_at: new Date('2026-09-19T00:00:00Z'),
  };
  const twoFaRow = {
    ...plainRow,
    two_factor_enabled: 1, two_factor_secret: 'JBSWY3DPEHPK3PXP',
    two_factor_backup_codes: null, two_factor_failed_attempts: 5,
    two_factor_locked_until: new Date(Date.now() + 581 * 1000).toISOString(),
  };
  let currentRow = plainRow;
  const dbStub = {
    query: async (sql, params) => {
      if (/SELECT \* FROM admins WHERE email/.test(sql)) {
        return params && params[0] === 'admin@goince.com' ? [[{ ...currentRow }]] : [[]];
      }
      if (/SELECT \* FROM admins WHERE id/.test(sql)) return [[{ ...currentRow }]];
      if (/SELECT \* FROM admins ORDER BY id/.test(sql)) return [[{ ...currentRow }]];
      if (/FROM roles WHERE/.test(sql)) return [[]];
      if (/FROM settings/.test(sql)) return [[]];
      return [[]];
    },
  };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: dbStub };

  const CSRF_TOKEN = 'test-csrf-token-live';
  const { csrfProtection } = require('../lib/csrf');
  function buildApp(withPending) {
    const app = express();
    app.set('trust proxy', true);
    app.set('view engine', 'ejs');
    app.set('views', path.join(__dirname, '..', 'views'));
    app.use(express.urlencoded({ extended: true }));
    app.use(express.json());
    app.use((req, res, next) => {
      req.session = { csrfToken: CSRF_TOKEN, cookie: {} };
      if (withPending) {
        req.session.twoFactorPendingLogin = { adminId: 1, adminEmail: 'admin@goince.com', rememberMe: false };
      }
      res.locals.siteName = 'Goince';
      res.locals.siteSettings = {};
      res.locals.assetUrl = (p) => p;
      res.locals.csrfToken = CSRF_TOKEN;
      next();
    });
    app.use(csrfProtection);
    app.use('/admin', require('../routes/admin'));
    return app;
  }
  function post(port, pathName, ip, body) {
    const data = Object.entries(body).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    return new Promise((resolve, reject) => {
      const req = http.request({
        method: 'POST', host: '127.0.0.1', port, path: pathName,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(data), 'X-Forwarded-For': ip },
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
  function get(port, pathName, ip) {
    return new Promise((resolve, reject) => {
      const req = http.request({ method: 'GET', host: '127.0.0.1', port, path: pathName, headers: { 'X-Forwarded-For': ip } },
        (res) => {
          const parts = [];
          res.on('data', (c) => parts.push(c));
          res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8') }));
        });
      req.on('error', reject);
      req.end();
    });
  }

  // Fake clock: the password lockout reads Date.now(), so the 5-minute
  // expiry is testable by moving the clock instead of waiting.
  const realNow = Date.now;
  let fakeNow = new Date('2026-12-05T12:00:00Z').getTime();
  Date.now = () => fakeNow;

  const app = buildApp(false);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  try {
    const IP = '203.0.113.99';
    await post(port, '/admin/login', IP, { _csrf: CSRF_TOKEN, email: 'admin@goince.com', password: 'wrong-one' });
    await post(port, '/admin/login', IP, { _csrf: CSRF_TOKEN, email: 'admin@goince.com', password: 'wrong-two' });
    await post(port, '/admin/login', IP, { _csrf: CSRF_TOKEN, email: 'admin@goince.com', password: 'wrong-three' });
    const locked = await post(port, '/admin/login', IP, { _csrf: CSRF_TOKEN, email: 'admin@goince.com', password: 'correct-password' });
    check('route (password): while locked the correct password is refused with a ticking countdown (300s / 5:00)',
      locked.status === 200
      && locked.body.includes('Too many incorrect password attempts. Sign-in is locked for this connection.')
      && locked.body.includes('data-lockout-seconds="300"') && locked.body.includes('>5:00<'),
      `status=${locked.status}`);
    check('route (password): the locked page carries no static "minute(s)" line',
      !locked.body.includes('minute(s)'));

    // 2FA step, live: GET with a pending login renders Step 2 without
    // the Forgot Password link; POST with a locked row ticks down.
    // NOTE: restore the REAL clock first — the password section above
    // runs on a fake Date.now, but the 2FA lock check reads the lock
    // with new Date() (real time), so the remaining seconds must be
    // computed on the real clock too. Re-stamp the lock-until fresh.
    Date.now = realNow;
    twoFaRow.two_factor_locked_until = new Date(Date.now() + 581 * 1000).toISOString();
    currentRow = twoFaRow;
    const app2 = buildApp(true);
    const server2 = app2.listen(0, '127.0.0.1');
    await new Promise((r) => server2.on('listening', r));
    const port2 = server2.address().port;
    try {
      const step = await get(port2, '/admin/login', '203.0.113.100');
      check('route (2FA): GET with a pending login renders Step 2 of 2',
        step.status === 200 && step.body.includes('Step 2 of 2'), `status=${step.status}`);
      check('route (2FA): that Step 2 page has NO "Forgot Password?" link',
        step.status === 200 && !step.body.includes('Forgot Password?'));
      const locked2fa = await post(port2, '/admin/login/two-factor', '203.0.113.100',
        { _csrf: CSRF_TOKEN, code: '000000' });
      check('route (2FA): a locked code step refuses with a ticking countdown (~9:40, from the row lock-until)',
        locked2fa.status === 200
        && locked2fa.body.includes('Too many wrong codes — sign-in is locked.')
        && /data-lockout-seconds="58\d"/.test(locked2fa.body)
        && />9:4[01]</.test(locked2fa.body),
        `status=${locked2fa.status}`);
    } finally {
      server2.close();
    }
  } finally {
    server.close();
    Date.now = realNow;
    delete require.cache[dbPath];
    delete require.cache[require.resolve('../routes/admin')];
  }

  console.log(`\nAdmin login + 2FA professional checks: ${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) { console.log('Failures: ' + failures.join(', ')); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
