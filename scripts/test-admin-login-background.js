// Admin login page background (fix/checkout-admin-backgrounds).
//
//   DESIGN-ONLY PR: the admin login page must not be white either.
//   Its background is now a branded deep navy gradient — the
//   checkout hero's own navy (linear-gradient 135deg #1a1a2e ->
//   #2c2c4a) with a faint gold glow at the top — FIXED in both
//   light and dark mode: the [data-theme="dark"] rule repeats the
//   identical background, so the page looks the same either way.
//   The login form itself is UNTOUCHED (same white-ish card in
//   light mode via --surface, same theme card in dark mode, same
//   fields, buttons, Show password, Remember Me and Forgot
//   Password link); background only. No other admin page's
//   background changes: the gradient appears exactly 3 times in
//   the file (the checkout hero, which already had it, plus the
//   light rule + the dark rule, both for .admin-login-body) and
//   no other admin background rule moves.
//
//   The new-behaviour checks here FAIL on the pre-fix code:
//   at the base SHA the light rule is `background: #eef1f5`
//   and the dark rule is `background: var(--navy)` (verified in
//   a worktree at the base SHA — see the PR body). The render
//   checks PASS there, as they should: no behaviour changed.
//
// No live MySQL needed: source checks + direct EJS renders
// (same locals as scripts/test-mobile-admin-audit.js).
//
// Run:  node scripts/test-admin-login-background.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const ejs = require('ejs');

const renderFile = util.promisify(ejs.renderFile);
const loginPath = path.join(__dirname, '..', 'views', 'admin', 'login.ejs');
const loginEjs = fs.readFileSync(loginPath, 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'style.css'), 'utf8');

const failures = [];
const passes = [];
function check(name, ok, detail) {
  if (ok) { passes.push(name); console.log(`  PASS  ${name}`); }
  else { failures.push(name); console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

function luminance(hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const f = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const [r, g, b] = rgb.map(f);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Comments stripped, so the documented values in the CSS header
// comment cannot fake a pass.
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

// The two login background rules (light + dark). Both must carry
// the identical fixed navy gradient with the gold glow.
const lightMatch = cssNoComments.match(/\.admin-login-body \{([^}]*)\}/);
const lightCss = lightMatch ? lightMatch[1] : '';
const darkMatch = cssNoComments.match(/\[data-theme="dark"\] \.admin-login-body \{([^}]*)\}/);
const darkCss = darkMatch ? darkMatch[1] : '';
const NAVY_GRADIENT = 'linear-gradient(135deg, #1a1a2e 0%, #2c2c4a 100%)';

(async () => {
  // ---------- 1. The background is branded navy, not white ----------
  check('login background: the light-mode .admin-login-body rule exists and is a deep navy gradient (not #eef1f5, not white)',
    lightCss.length > 0
    && lightCss.includes(NAVY_GRADIENT)
    && !/#eef1f5/.test(lightCss) && !/#ffffff/.test(lightCss) && !/#fff;/.test(lightCss));
  check('login background: a faint gold glow sits at the top (gold accent, alpha <= 0.20, fading to transparent)',
    /radial-gradient\(ellipse 640px 300px at 50% -60px, rgba\(240, 165, 0, 0\.20\), rgba\(240, 165, 0, 0\) 70%\)/.test(lightCss));
  check('login background: the base colour is the dark navy #1a1a2e (luminance well below white, so the page is dark, not near-white)',
    /background-color: #1a1a2e;/.test(lightCss) && luminance('#1a1a2e') < 0.05);
  check('login background: NO theme var and NO image in the background (fixed hex + fixed rgba only)',
    !/var\(--/.test(lightCss) && !/url\(/.test(lightCss));
  check('login background: the gradient uses existing palette colours only (checkout hero navy #1a1a2e / #2c2c4a + gold)',
    (() => {
      const found = [...new Set((lightCss.match(/#[0-9a-fA-F]{3,8}/g) || []).map((h) => h.toLowerCase()))];
      return found.length === 2 && found.includes('#1a1a2e') && found.includes('#2c2c4a');
    })());

  // ---------- 2. Fixed palette: identical in light and dark ----------
  check('login background: the dark-mode rule repeats the IDENTICAL navy gradient + gold glow (fixed — same page in both themes)',
    darkCss.length > 0 && darkCss.includes(NAVY_GRADIENT)
    && /radial-gradient\(ellipse 640px 300px at 50% -60px, rgba\(240, 165, 0, 0\.20\), rgba\(240, 165, 0, 0\) 70%\)/.test(darkCss)
    && !/var\(--navy\)/.test(darkCss));
  check('login background: light and dark rules carry IDENTICAL background declarations (no theme difference at all — layout stays in the light rule only)',
    (() => {
      const bgOf = (rule) => (rule.match(/background-(?:color|image|repeat):[^;]+;/g) || []).join(' ');
      return bgOf(lightCss).length > 0 && bgOf(lightCss) === bgOf(darkCss);
    })());
  check('login background: the navy gradient appears exactly 3 times in the whole file (checkout hero + light login + dark login — no other page got it)',
    (cssNoComments.split(NAVY_GRADIENT).length - 1) === 3
    && (cssNoComments.match(/(^|\n)\.admin-login-body \{/g) || []).length === 1
    && (cssNoComments.match(/\[data-theme="dark"\] \.admin-login-body \{/g) || []).length === 1);

  // ---------- 3. The login form itself is UNTOUCHED ----------
  check('login form: the login box rule is the PR #147 restyle (392px, gold top edge, 12px radius — still a theme surface card with the same padding, border and shadow)',
    /\.admin-login-box \{ background: var\(--surface\); padding: 40px; border-radius: 12px; width: 392px; max-width: calc\(100vw - 32px\); border: 1px solid #dde3ea; border-top: 3px solid var\(--accent\); box-shadow: 0 8px 24px rgba\(0,0,0,\.08\); position: relative; \}/.test(cssNoComments));
  check('login form: layout rules untouched (full-viewport flex centring, logo, form column, inputs, links)',
    /display: flex; align-items: center; justify-content: center; min-height: 100vh;/.test(lightCss)
    && /\.admin-login-box form \{ display: flex; flex-direction: column; gap: 10px; \}/.test(cssNoComments)
    && /\.admin-login-box input \{ padding: 10px; border: 1px solid var\(--border-strong\);/.test(cssNoComments));

  // ---------- 4. Contrast: the page still reads ----------
  check('login contrast: white text on the navy gradient endpoints clears AA (17.06:1 on #1a1a2e, 13.41:1 on #2c2c4a)',
    contrast('#ffffff', '#1a1a2e') >= 4.5 && contrast('#ffffff', '#2c2c4a') >= 4.5);
  check('login contrast: gold #f0a500 on the navy endpoints clears AA (8.19:1 / 6.44:1 — the gold glow never carries text)',
    contrast('#f0a500', '#1a1a2e') >= 4.5 && contrast('#f0a500', '#2c2c4a') >= 4.5);

  // ---------- 5. Render: the form still renders intact ----------
  const baseLocals = {
    siteName: 'Goince', siteSettings: { logo_url: '/icons/icon-192.png' },
    assetUrl: (p) => p, csrfToken: 'tok123', error: '',
  };
  const html = await renderFile(loginPath, baseLocals);
  check('login render: body.admin-login-body + .admin-login-box + logo + "Goince Admin" heading render',
    html.includes('class="admin-login-body"') && html.includes('class="admin-login-box"')
    && html.includes('class="admin-login-logo"') && html.includes('Goince Admin'));
  check('login render: form posts to /admin/login with email + password fields (same names/ids) and the Show password toggle',
    /<form action="\/admin\/login" method="POST">/.test(html)
    && html.includes('name="email"') && html.includes('type="email"')
    && html.includes('name="password"') && html.includes('id="admin-password"')
    && html.includes('class="password-toggle-btn"') && html.includes('>Show</button>'));
  check('login render: Remember Me checkbox + Login button + Forgot Password link still there',
    html.includes('name="remember_me"') && html.includes('Remember Me')
    && html.includes('class="btn-primary"') && html.includes('>Login</button>')
    && html.includes('href="/admin/forgot-password"') && html.includes('Forgot Password?'));
  check('login render: CSRF field include + stylesheet link + one-time theme migration still present',
    loginEjs.includes("include('../partials/csrf-field')")
    && html.includes('/css/style.css') && html.includes('goince-theme-whmcs-v1'));
  const errHtml = await renderFile(loginPath, Object.assign({}, baseLocals, { error: 'Wrong password' }));
  check('login render: an error still shows in .error-msg',
    errHtml.includes('class="error-msg"') && errHtml.includes('Wrong password'));
  const msgHtml = await renderFile(loginPath, Object.assign({}, baseLocals, { message: 'Password reset — check your email' }));
  check('login render: a message still shows in .success-msg',
    msgHtml.includes('class="success-msg"') && msgHtml.includes('Password reset'));

  console.log(`\n${passes.length} passed, ${failures.length} failed.`);
  if (failures.length) {
    console.log('Failures:');
    failures.forEach((f) => console.log(`  - ${f}`));
    process.exit(1);
  }
})().catch((err) => {
  console.error('TEST CRASH:', err);
  process.exit(1);
});
