// Midnight Neon Premium console look
// (feat/chat-console-midnight-neon).
// Owner-approved demo applied to the ENTIRE live chat admin
// console: deep navy #070d1f, cyan->violet->magenta gradient
// header / active states / send button, glass cards, rounded
// bubbles (own gradient, customer deep navy #1c2b66),
// premium shadows, 16-20px corners. One shared layer at the
// end of chat-service/views/partials/head.ejs so every
// console page gets it; light mode stays readable (pale
// periwinkle glass + dark navy text, same gradient header);
// mobile 360-430px audit rules are re-pinned, not regressed.
// Presentation only: no markup/ID/class/behaviour change,
// customer widget untouched.
//
// Run:  node scripts/test-chat-console-midnight-neon.js
'use strict';
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const head = read('chat-service/views/partials/head.ejs');
const at = head.indexOf('MIDNIGHT NEON PREMIUM');
const css = head.slice(at, head.indexOf('</style>'));
const rule = (re) => re.test(css);

check('neon layer exists and is the last console layer (wins cascade)',
  at > head.indexOf('MOBILE LIVE CHAT AUDIT')
  && at > head.indexOf('SHOP ADMIN PANEL COPY'));
check('theme-color meta is midnight navy',
  head.includes('<meta name="theme-color" content="#0d1736">'));

// --- palette: dark = demo, light = readable ---
check('dark bg is deep navy #070d1f, list pane #0d1736',
  rule(/html\[data-theme="dark"\] \{[^}]*--admin-bg: #070d1f; --bg: #070d1f;/)
  && rule(/html\[data-theme="dark"\] \.chat-inbox-list \{ background: rgba\(13, 23, 54, \.82\); \}/));
check('dark glass surface + borders #22336b / #2a3a75',
  rule(/--surface: rgba\(19, 30, 66, \.74\);/)
  && rule(/--border: #22336b; --border-strong: #2a3a75;/));
check('gradient token cyan->violet->magenta',
  rule(/--mn-grad: linear-gradient\(90deg, #0e7490, #6d28d9, #be185d\);/)
  && rule(/--mn-grad-bright: linear-gradient\(90deg, #0e7490, #7c3aed, #db2777\);/));
check('light mode: clean white/neutral + navy text, gradient accent only',
  rule(/:root \{[\s\S]*?--admin-bg: #f4f6f9; --bg: #f4f6f9;/)
  && rule(/--text: #14213d; --text-strong: #0b1730;/)
  && rule(/--surface: #ffffff; --surface-2: #f1f5f9;/)
  && !head.includes('--admin-bg: #e7ebfb'));
check('default theme behaviour unchanged (light unless stored dark)',
  head.includes("stored === 'dark' ? 'dark' : 'light'"));

// --- header / active / send ---
check('header bar is the gradient, both themes',
  rule(/\.admin-topbar \{\s*background: var\(--mn-grad\);/));
check('green Online pill on the header',
  rule(/\.chat-presence-pill \{\s*background: #16a34a;/));
check('active menubar item is a glass pill on the gradient',
  rule(/\.admin-topnav-link\.is-active, \.admin-topnav-btn\.is-active,/)
  && rule(/background: rgba\(255, 255, 255, \.24\);/));
check('drawer active item + settings nav active use gradient/violet',
  rule(/\.admin-sidebar nav a\[aria-current="page"\],[\s\S]*?background: var\(--mn-grad\);/)
  && rule(/\.chat-settings-nav-item\.is-active \{/));
check('primary buttons + send are gradient pills',
  rule(/\.chat-btn \{\s*background: var\(--mn-grad\);[^}]*border-radius: 999px;/)
  && rule(/#chat-send-btn, html\[data-theme="dark"\] #chat-send-btn \{\s*background: var\(--mn-grad\);/));
check('active tabs (Active/History, view row, filters) are gradient',
  rule(/\.chat-primary-tabs a\.chat-primary-tab\.is-active,[\s\S]*?background: var\(--mn-grad\); color: #fff;/));

// --- glass cards / corners / shadows ---
check('glass cards: translucent + blur + 18px corners + premium shadow',
  rule(/\.chat-card, \.chat-settings section, \.chat-stat-card,[\s\S]*?border-radius: 18px; box-shadow: var\(--admin-elev\);/)
  && rule(/backdrop-filter: blur\(14px\) saturate\(1\.35\);/));
check('dropdowns stay small but glass/rounded (owner rule)',
  rule(/\.admin-topnav-menu, \.admin-dropdown-menu, \.admin-topbar-search,/)
  && head.includes('max-height: calc(100dvh - 76px)'));

// --- inbox + conversation (demo details) ---
check('search is a pill',
  rule(/\.chat-search input \{\s*border-radius: 999px;/));
check('waiting chat: gradient-tinted card + amber Waiting badge',
  rule(/\.chat-conv-list li\.is-waiting \{\s*background: linear-gradient\(90deg, rgba\(245, 158, 11, \.20\)/)
  && rule(/\.chat-pill-waiting \{\s*background: #f59e0b; color: #451a03;/));
check('conversation radial glow top-right',
  rule(/\.chat-box \{\s*background:\s*radial-gradient\(640px 420px at 102% -8%, rgba\(219, 39, 119, \.18\)/));
check('own bubble gradient cyan->violet, customer deep navy #1c2b66',
  rule(/--mn-grad-bubble: linear-gradient\(135deg, #0e7490, #6d28d9\);/)
  && rule(/\.chat-admin-bubble, html\[data-theme="dark"\] \.chat-admin-bubble \{\s*background: var\(--mn-grad-bubble\);/)
  && rule(/html\[data-theme="dark"\] \.chat-customer \{\s*background: #1c2b66;/));
check('bubbles rounded 20px, composer pill glass 24px',
  rule(/\.chat-bubble \{ border-radius: 20px;/)
  && rule(/\.chat-composer-inner \{[\s\S]*?border-radius: 24px;/)
  && rule(/\.chat-reply textarea \{ background: transparent; border: none;/));

// --- page coverage: every console view includes the head ---
const consoleViews = [
  'conversations', 'conversation', 'dashboard', 'settings', 'calls',
  'tickets', 'ticket', 'contacts', 'contact', 'reports',
  'login', 'profile', 'visitors', 'pipeline', 'activities',
  'bookings', 'admin-feedback', 'leads', 'agent-chat',
  'agent-thread', 'agent-groups', 'multi-chat', 'global-search',
  'shortcuts-help', 'accept-invite',
];
for (const v of consoleViews) {
  check(v + ' page includes shared console head (gets neon look)',
    read('chat-service/views/' + v + '.ejs').includes("include('partials/head'"));
}
check('dashboard inline styles are overridden (higher specificity)',
  rule(/body \.dash-kpi, body \.dash-panel, body \.dash-attention \{/)
  && rule(/body \.dash-chart \.bar \{ fill: #8b5cf6; \}/));
check('login: midnight backdrop + glass card + gradient shield',
  rule(/body\.admin-login-body \{\s*background:[\s\S]*?linear-gradient\(160deg, #0d1736 0%, #070d1f 70%\)/)
  && rule(/\.admin-login-shield \{ background: var\(--mn-grad\);/));
check('call overlay navy glass, accept/end colours untouched',
  rule(/#glc-call-bar \{ background: rgba\(7, 13, 31, \.74\); \}/)
  && head.includes('#25d366'));
const room = read('chat-service/views/call-room.ejs');
check('call room backdrop navy glass, controls untouched',
  room.includes('Midnight Neon Premium')
  && room.includes('linear-gradient(180deg, #0d1736 0%, #070d1f 60%')
  && room.includes('.tile.speaking { border-color: #25d366;'));

// --- served markup: render the head for key pages ---
for (const title of ['Inbox', 'Dashboard', 'Chat Settings', 'Sign in',
  'Calls', 'Tickets', 'Contacts', 'Reports', 'My Profile']) {
  const html = ejs.render(head, { title },
    { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
  check('served head for "' + title + '" carries the neon layer',
    html.includes('MIDNIGHT NEON PREMIUM') && html.includes('#070d1f')
    && html.includes('linear-gradient(90deg, #0e7490, #6d28d9, #be185d)'));
}
const adminHtml = ejs.render(head,
  { title: 'Inbox', adminEmail: 'owner@example.com', csrfToken: 'x' },
  { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
check('signed-in shell keeps menubar + one presence control, no duplicate search on Inbox',
  adminHtml.includes('<header class="admin-topbar">')
  && !adminHtml.includes('chat-top-pill chat-presence-pill')
  && adminHtml.includes('Go away (you are Online)')
  && !adminHtml.includes('id="admin-topbar-search-btn"')
  && adminHtml.includes('id="chat-theme-toggle"'));

// --- mobile + no-regression guards ---
check('mobile 430px: compact top bar + Sound truncates (audit kept)',
  rule(/@media \(max-width: 430px\) \{[\s\S]*?\.chat-alert-toggle \{\s*max-width: 92px; overflow: hidden;/)
  && head.includes('body:not(.admin-login-body) { height: var(--chat-vvh, 100dvh); }'));
check('mobile bubbles/composer cannot force horizontal scroll',
  rule(/@media \(max-width: 430px\) \{[\s\S]*?\.chat-bubble \{ max-width: 86%; \}/));
check('customer widget stylesheet untouched by this layer',
  !read('public/css/style.css').includes('MIDNIGHT NEON PREMIUM')
  && !read('views/partials/live-chat-widget.ejs').includes('MIDNIGHT NEON'));
check('no new dependencies (chat-service package.json unchanged shape)',
  !read('chat-service/package.json').includes('midnight'));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
