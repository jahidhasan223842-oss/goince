// Admin profile menu that actually works (fix/admin-profile-menu-works).
//
// PR #145 added a "section nav" that was ONLY a row of pill anchor
// links — no tab switching, no active state, no JavaScript at all.
// Clicking a pill only scrolled, every section stayed visible in one
// long single column, and the sticky top bar (56px) hid the section
// title because no scroll-margin-top existed anywhere. Donal found
// it live on 2026-12-05: "the menu does not work at all, the details
// are all stacked on one side, and it looks the same".
//
// The previous PR's verification was suite-only (EJS renders) and
// NEVER clicked the menu — that is how this bug shipped. This suite
// clicks it, in jsdom:
//
//   1. Layout: desktop is a real two-column grid (sticky menu left,
//      content right); on phones the menu is a horizontal scrollable
//      pill row. Existing admin palette only (gold var(--accent)).
//   2. Click simulation: load the rendered profile page, click EACH
//      of the seven menu items in turn, and assert (a) only that
//      section is visible, (b) the clicked item carries the active
//      state (.is-active + aria-current), (c) the URL hash matches.
//   3. Hash load: load the page with #two-factor in the URL and assert
//      the Two-Factor section is the one shown (this is the link the
//      admin header's backup-code banner points at). An unknown hash
//      falls back to Overview.
//   4. No-JS fallback: with JavaScript off, all sections stay visible
//      AND every section card carries scroll-margin-top (72px) so an
//      anchor jump never hides a title under the sticky top bar.
//   5. Everything else is untouched: all 7 anchor ids, the hero, the
//      photo cropper JS, the 2FA stepped setup + backup codes, all
//      form actions/field names (those are covered by
//      test-admin-profile.js / test-admin-two-factor.js and re-checked
//      here only for the scripts this PR touches).
//
// No live MySQL needed: direct EJS renders + jsdom + CSS source checks.
// jsdom is a devDependency (npm install --save-dev jsdom).
//
// Run:  node scripts/test-admin-profile-menu.js
// Exit code 0 = all checks passed.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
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
const profileEjs = read(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'));

const SECTIONS = [
  ['profile-overview', 'Overview'],
  ['profile-photo', 'Photo'],
  ['profile-details', 'Details'],
  ['change-email', 'Email'],
  ['change-password', 'Password'],
  ['two-factor', 'Two-Factor'],
  ['forgot-password', 'Forgot Password'],
];

const baseLocals = {
  siteName: 'Goince', siteSettings: {}, theme: 'light', csrfToken: 'test-csrf',
  adminEmail: 'admin@goince.com', adminRole: 'Owner', adminPermissions: null,
  adminNotifications: { pendingOrders: 0, phoneQueue: 0, unreadMessages: 0, pendingReviews: 0, openOrders: 0, total: 0 },
  adminCurrentPath: '/admin/profile', searchQuery: '',
  adminName: 'admin', adminRoleLabel: 'Owner', memberSince: '19 Sep 2026',
  pwOk: false, pwMessage: null, profileOk: false, profileMessage: null,
  emailConfigured: false,
  twoFactorEnabled: false, twoFactorBackupCount: 0, twoFactorSetup: null, twoFactorNewBackupCodes: null,
};

function loadPage(html, url) {
  // runScripts: 'dangerously' runs the page's own inline scripts
  // (menu + cropper + 2FA copy/print + footer) exactly as a browser
  // would; external <script src> files are NOT fetched by jsdom
  // by default, which matches a render-only test.
  const dom = new JSDOM(html, { url, runScripts: 'dangerously', pretendToBeVisual: true });
  return dom.window.document;
}

function visibleIds(doc) {
  return SECTIONS.map(([id]) => id)
    .filter((id) => { const el = doc.getElementById(id); return el && !el.hidden; });
}

function activeLinkId(doc) {
  const link = doc.querySelector('.admin-profile-nav a.is-active');
  return link ? link.getAttribute('href').slice(1) : null;
}

(async () => {
  // ------------------------------------------------ 1 — static: layout
  check('profile page is a two-column grid on desktop (menu left, content right)',
    /\.admin-profile-page\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*220px minmax\(0, 1fr\)/.test(css),
    '.admin-profile-page is not a 220px + 1fr grid');
  check('profile page is wide enough for sidebar + content (1020px, not the old 760px single column)',
    /\.admin-profile-page\s*\{[^}]*max-width:\s*1020px/.test(css),
    'max-width is not 1020px');
  check('menu is a sticky vertical list on desktop (top 72px, under the 56px top bar)',
    /\.admin-profile-nav\s*\{[^}]*position:\s*sticky[^}]*top:\s*72px/.test(css),
    '.admin-profile-nav is not sticky at top 72px');
  check('active menu item carries the gold accent (left bar, admin palette)',
    /\.admin-profile-nav a\.is-active\s*\{[^}]*border-left-color:\s*var\(--accent\)/.test(css),
    'no gold .is-active rule on the menu');
  check('menu items are keyboard-focusable with a visible gold focus ring',
    css.includes('.admin-profile-nav a:focus-visible')
    && /\.admin-profile-nav a:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/.test(css),
    'no :focus-visible gold outline on menu links');
  check('mobile (768px): menu becomes a horizontal scrollable pill row above the content',
    css.includes('.admin-profile-nav { position: static; flex-direction: row;')
    && css.includes('overflow-x: auto')
    && css.includes('.admin-profile-page { grid-template-columns: 1fr;'),
    'no mobile pill-row rules');
  check('mobile: the active pill is gold with navy text (same as the category-bar active pill)',
    /\.admin-profile-nav a\.is-active\s*\{[^}]*background:\s*var\(--accent\)[^}]*color:\s*var\(--navy\)/.test(css),
    'no gold mobile active pill');

  // --------------------------------------- 2 — static: scroll-margin-top
  check('every profile card has scroll-margin-top 72px (sticky top bar never covers a title)',
    /\.admin-profile-card\s*\{[^}]*scroll-margin-top:\s*72px/.test(css),
    'no 72px scroll-margin-top on .admin-profile-card');
  check('all seven sections are profile cards, so all seven get the scroll-margin',
    SECTIONS.every(([id]) => new RegExp(`class="admin-profile-card[^"]*" id="${id}"`).test(profileEjs)),
    'a section is not a .admin-profile-card');
  check('hidden sections are really hidden (explicit [hidden] rule — the menu hides with the hidden attribute)',
    css.includes('.admin-profile-card[hidden] { display: none; }'),
    'no .admin-profile-card[hidden] rule');

  // --------------------------------------- 3 — static: the menu script
  check('profile template has the real menu script (not anchor links only)',
    profileEjs.includes('fix/admin-profile-menu-works')
    && profileEjs.includes("document.querySelector('.admin-profile-nav')")
    && profileEjs.includes('history.replaceState')
    && profileEjs.includes('scrollIntoView')
    && profileEjs.includes("aria-current"),
    'menu script missing or incomplete');
  check('photo cropper JS is untouched (verbatim from fix/admin-profile-photo)',
    profileEjs.includes('admin-photo-crop-box') && /var p = 64;/.test(profileEjs)
    && profileEjs.includes('Profile photo cropper (fix/admin-profile-photo)'),
    'cropper script changed');
  check('2FA copy/print JS is untouched',
    profileEjs.includes('two-factor-copy-codes') && profileEjs.includes('two-factor-print-codes')
    && profileEjs.includes('2FA copy / print buttons (fix/admin-profile-modern-2fa)'),
    '2FA script changed');

  // --------------------------------------- 4 — render + click simulation
  const html = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'), baseLocals);
  check('profile page renders for the click test',
    html.includes('admin-profile-nav') && html.includes('admin-profile-content'),
    'render missing nav or content wrapper');

  const doc = loadPage(html, 'http://localhost/admin/profile');
  check('initial load (no hash): only Overview is visible',
    JSON.stringify(visibleIds(doc)) === JSON.stringify(['profile-overview']),
    `visible: ${visibleIds(doc).join(', ')}`);
  check('initial load: Overview link is the active one',
    activeLinkId(doc) === 'profile-overview' && doc.querySelector('.admin-profile-nav a.is-active').getAttribute('aria-current') === 'true',
    `active: ${activeLinkId(doc)}`);

  // Click EACH of the seven menu items in turn — the check PR #145
  // never did. After every click: only that section visible, the
  // clicked item active, the URL hash matching.
  for (const [id, label] of SECTIONS) {
    const link = doc.querySelector(`.admin-profile-nav a[href="#${id}"]`);
    if (!link) { check(`click "${label}": menu link exists`, false, 'link missing'); continue; }
    link.click();
    const visible = visibleIds(doc);
    check(`click "${label}": only the ${label} section is visible`,
      JSON.stringify(visible) === JSON.stringify([id]),
      `visible: ${visible.join(', ')}`);
    check(`click "${label}": the ${label} menu item is active (gold)`,
      activeLinkId(doc) === id && link.classList.contains('is-active')
      && link.getAttribute('aria-current') === 'true',
      `active: ${activeLinkId(doc)}`);
    check(`click "${label}": URL hash is #${id}`,
      doc.defaultView.location.hash === `#${id}`,
      `hash: ${doc.defaultView.location.hash}`);
    check(`click "${label}": every other menu item is inactive`,
      SECTIONS.filter(([other]) => other !== id).every(([other]) => {
        const otherLink = doc.querySelector(`.admin-profile-nav a[href="#${other}"]`);
        return otherLink && !otherLink.classList.contains('is-active') && !otherLink.hasAttribute('aria-current');
      }),
      'a non-clicked item still carries .is-active');
  }

  // --------------------------------------- 5 — hash load
  const docHash = loadPage(html, 'http://localhost/admin/profile#two-factor');
  check('load with #two-factor: only the Two-Factor section is shown',
    JSON.stringify(visibleIds(docHash)) === JSON.stringify(['two-factor']),
    `visible: ${visibleIds(docHash).join(', ')}`);
  check('load with #two-factor: the Two-Factor menu item is active',
    activeLinkId(docHash) === 'two-factor',
    `active: ${activeLinkId(docHash)}`);

  const docUnknown = loadPage(html, 'http://localhost/admin/profile#no-such-section');
  check('load with an unknown hash: falls back to Overview (nothing blank)',
    JSON.stringify(visibleIds(docUnknown)) === JSON.stringify(['profile-overview']),
    `visible: ${visibleIds(docUnknown).join(', ')}`);

  // Same hash load with 2FA ON — the state the admin header's
  // backup-code banner links into (/admin/profile#two-factor).
  const html2fa = await renderFile(path.join(__dirname, '..', 'views', 'admin', 'profile.ejs'),
    { ...baseLocals, twoFactorEnabled: true, twoFactorBackupCount: 7 });
  const doc2fa = loadPage(html2fa, 'http://localhost/admin/profile#two-factor');
  check('load with #two-factor while 2FA is ON: Two-Factor section shown with its content',
    JSON.stringify(visibleIds(doc2fa)) === JSON.stringify(['two-factor'])
    && doc2fa.getElementById('two-factor').textContent.includes('2FA is ON'),
    `visible: ${visibleIds(doc2fa).join(', ')}`);

  // --------------------------------------- 6 — no-JS fallback
  const docNoJs = new JSDOM(html, { url: 'http://localhost/admin/profile#two-factor' }).window.document;
  check('no-JS: all seven sections stay visible (the menu script never runs)',
    JSON.stringify(visibleIds(docNoJs)) === JSON.stringify(SECTIONS.map(([id]) => id)),
    `visible: ${visibleIds(docNoJs).join(', ')}`);
  check('no-JS: no section carries a hidden attribute',
    docNoJs.querySelectorAll('.admin-profile-card[hidden]').length === 0,
    'a section is hidden without JavaScript');
  check('no-JS: every menu link is still a real anchor to its section (keyboard + anchor jump work)',
    SECTIONS.every(([id]) => {
      const link = docNoJs.querySelector(`.admin-profile-nav a[href="#${id}"]`);
      return link && link.tagName === 'A' && docNoJs.getElementById(id);
    }),
    'a menu link is not a real anchor');

  console.log(`\n${passes.length} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('Failed checks:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exit(1);
  }
  process.exit(0);
})().catch((e) => { console.error('SUITE ERROR:', e); process.exit(1); });
