// Chat console = shop admin panel UI copy (feat/chat-admin-ui-copy).
// The owner asked for the shop admin menubar / profile / dark-light
// mode copied exactly onto the live-chat console, with only the
// content staying live chat. This suite renders the real head +
// login partials and drives the shell in a DOM: one-line teal
// top bar with dropdown menubar, search, bell, View Site globe,
// theme toggle and profile pill/menu; slate mobile drawer with
// collapsible groups; breadcrumb; admin colours in both themes
// (soft off-white light, navy/gold dark); settings-tab look; and
// the chat features still present (Active/History/Waiting/My/
// Unread links, sound toggle, presence, join/now-viewing markup).
//
// Run:  node scripts/test-chat-admin-ui-copy.js
'use strict';
const fs = require('fs');
const path = require('path');
const ejs = require('ejs');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0; let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed += 1; console.log('  PASS  ' + name); }
  else { failed += 1; console.log('  FAIL  ' + name + (detail ? ' — ' + detail : '')); }
}

const headSrc = read('chat-service/views/partials/head.ejs');
const adminCss = read('public/css/style.css');
const adminHeader = read('views/partials/admin-header.ejs');

// --- copied tokens: every admin colour used by the console must
// exist verbatim in the shop admin stylesheet ---
for (const token of ['--admin-topbar: #0f4c5c', '--admin-topbar-active: #155e6e',
  '--admin-blue: #1a7bb9', '--admin-slate: #2c3e50', '--admin-bg: #eef1f5',
  '--dropdown-hover: #ddd5f8', '--table-hover: #c9d9e8']) {
  check('token copied from shop admin: ' + token,
    headSrc.includes(token) && adminCss.includes(token));
}
check('light surface is soft off-white #f7f9fb, never pure white',
  headSrc.includes('--surface: #f7f9fb') && adminCss.includes('--surface: #f7f9fb'));
check('dark admin palette copied (#0b1120 bg, #111c2f surface, gold primary)',
  headSrc.includes('--bg: #0b1120') && headSrc.includes('--surface: #111c2f')
  && /html\[data-theme="dark"\] \.chat-btn \{ background: var\(--accent-gold\)/.test(headSrc));
check('floating cards use admin elevation + 12px radius',
  headSrc.includes('--admin-elev: 0 6px 20px rgba(15, 23, 42, 0.12)')
  && /\.chat-card, \.chat-settings section, \.chat-stat-card, \.chat-welcome-card, \.chat-visited \{[^}]*border-radius: 12px; box-shadow: var\(--admin-elev\)/.test(headSrc));
check('settings tab pills row removed by owner (no tab CSS left)',
  !headSrc.includes('.chat-settings-tab')
  && adminCss.includes('.settings-tab[aria-selected="true"] { background: var(--accent); color: var(--navy);'));
check('no neon console identity left (no gradient send/active, no glow bg)',
  !headSrc.includes('--neon-grad') && !headSrc.includes('#05070f')
  && !headSrc.includes('background: var(--neon-grad)'));
check('widget untouched marker still in shop css',
  adminCss.includes('--glc-neon-grad') || adminCss.includes('#glc-toggle'));

// --- render the shell for an owner with a photo ---
const ownerHtml = ejs.render(headSrc, {
  title: 'Inbox', adminEmail: 'owner@goince.com', adminName: 'Jahid',
  isOwner: true, currentAgent: { avatarUrl: 'https://goince.com/uploads/a.jpg' },
  csrfToken: 'tok', presenceOnline: true, unreadCount: 3,
}, { filename: path.join(root, 'chat-service/views/partials/head.ejs') })
  + '<p>content</p></main></div></div></body></html>';
for (const marker of ['<header class="admin-topbar">', 'admin-topnav',
  'data-topnav-btn', 'admin-topnav-menu',
  'id="admin-bell-btn"', 'admin-bell-badge', 'View Site',
  'class="theme-toggle-btn admin-topbar-theme-btn"', 'onclick="toggleGoinceTheme()"',
  'admin-user-btn', 'admin-profile-menu', 'admin-profile-role-badge',
  '👤 My Profile', '🚪 Logout', 'admin-breadcrumb',
  'id="admin-sidebar"', 'admin-nav-group-btn', 'id="admin-menu-btn"',
  'id="chat-alert-toggle"', 'Go away']) {
  check('shell markup: ' + marker, ownerHtml.includes(marker));
}
check('profile shows photo, name, email, Owner role',
  ownerHtml.includes('https://goince.com/uploads/a.jpg')
  && ownerHtml.includes('>Jahid<') && ownerHtml.includes('owner@goince.com')
  && ownerHtml.includes('>Owner<'));
const profileMenuHtml = ownerHtml.slice(
  ownerHtml.indexOf('id="admin-user-menu"'),
  ownerHtml.indexOf('</header>'));
check('profile menu has no Settings/Security/Branding links (owner request)',
  !profileMenuHtml.includes('⚙️ Settings')
  && !profileMenuHtml.includes('Security (2FA)')
  && !profileMenuHtml.includes('Branding (logo)')
  && !profileMenuHtml.includes('href="/admin/settings"')
  && !profileMenuHtml.includes('href="/admin/settings#security"')
  && !profileMenuHtml.includes('href="/admin/settings#branding"')
  && profileMenuHtml.includes('👤 My Profile')
  && profileMenuHtml.includes('Go away')
  && profileMenuHtml.includes('🚪 Logout'));
check('menubar groups are Manage / Settings (simplify: no duplicate Chats dropdown)',
  ['>Manage ', '>Settings</a>'].every((g) => ownerHtml.includes(g)) && !ownerHtml.includes('>Chats ')
  && adminHeader.includes('admin-topnav-btn'));
const topnavHtml = ownerHtml.slice(ownerHtml.indexOf('<nav class="admin-topnav"'),
  ownerHtml.indexOf('<div class="admin-topbar-right">'));
check('menubar: only Inbox/Manage/Settings on the bar (no overlap row)',
  (topnavHtml.match(/admin-topnav-link/g) || []).length === 2
  && (topnavHtml.match(/data-topnav-btn/g) || []).length === 1
  && topnavHtml.includes('>🏠 Inbox</a>') && topnavHtml.includes('>Settings</a>'));
check('menubar: secondary pages inside Manage dropdown, still reachable',
  ['/admin/tickets','/admin/contacts','/admin/visitors','/admin/pipeline',
   '/admin/activities','/admin/bookings','/admin/feedback','/admin/reports',
   '/admin/leads','/admin/agent-chat']
    .every((href) => topnavHtml.includes('href="' + href + '" class="admin-topnav-menu-link')));
check('menubar: no-overlap CSS (brand truncates, menu scrolls, narrow hides)',
  headSrc.includes('.admin-brand-name { overflow: hidden; text-overflow: ellipsis;')
  && headSrc.includes('.admin-topnav-menu { max-height: calc(100vh - 76px); overflow-y: auto; }')
  && headSrc.includes('@media (max-width: 1400px)'));
// feat/chat-advanced declutter: Agents/Saved replies/FAQ live in
// Settings only, no longer duplicated in the Manage menu.
check('slim menubar links: Waiting (bell) + Reports + Chat Settings, no Stats duplicate',
  ['Waiting to join', 'Reports', 'Chat Settings']
    .every((label) => ownerHtml.includes(label))
  && !ownerHtml.includes('/admin/stats')
  && !ownerHtml.includes('Saved replies'));
check('one search per surface: no top-bar search on Inbox (inbox has its own)',
  !ownerHtml.includes('id="admin-topbar-search-btn"'));

// --- drive it in a DOM: theme, dropdowns, drawer ---
const dom = new JSDOM(ownerHtml, {
  url: 'https://expert.goince.com/admin',
  runScripts: 'dangerously', pretendToBeVisual: true,
});
const doc = dom.window.document;
check('theme: light by default like shop admin',
  doc.documentElement.getAttribute('data-theme') === 'light');
check('theme: toggle shows 🌙 in light mode',
  doc.getElementById('chat-theme-toggle').textContent === '🌙');
dom.window.toggleGoinceTheme();
check('theme: toggle switches to dark, ☀️, persisted as goince-theme',
  doc.documentElement.getAttribute('data-theme') === 'dark'
  && doc.getElementById('chat-theme-toggle').textContent === '☀️'
  && dom.window.localStorage.getItem('goince-theme') === 'dark');
dom.window.toggleGoinceTheme();
check('theme: toggle back to light persisted',
  doc.documentElement.getAttribute('data-theme') === 'light'
  && dom.window.localStorage.getItem('goince-theme') === 'light');

const profileBtn = doc.getElementById('admin-user-btn');
profileBtn.click();
check('profile menu opens on click (.open, aria-expanded)',
  doc.getElementById('admin-user-menu').classList.contains('open')
  && profileBtn.getAttribute('aria-expanded') === 'true');
doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
check('profile menu closes on Esc',
  !doc.getElementById('admin-user-menu').classList.contains('open'));

const chatsBtn = doc.querySelector('[data-topnav-btn]');
chatsBtn.click();
check('menubar dropdown opens on click, one at a time',
  chatsBtn.parentElement.querySelector('.admin-topnav-menu').classList.contains('open'));
doc.getElementById('admin-bell-btn').click();
check('bell menu opens and closes the menubar dropdown',
  doc.getElementById('admin-bell-menu').classList.contains('open')
  && !chatsBtn.parentElement.querySelector('.admin-topnav-menu').classList.contains('open'));
doc.body.click();
check('outside click closes bell menu',
  !doc.getElementById('admin-bell-menu').classList.contains('open'));

check('search: Inbox shell has no duplicate top-bar search box',
  !doc.getElementById('admin-topbar-search-btn'));

doc.getElementById('admin-menu-btn').click();
check('hamburger opens the slate drawer + overlay',
  doc.getElementById('admin-sidebar').classList.contains('open')
  && doc.getElementById('admin-sidebar-overlay').classList.contains('open')
  && doc.body.classList.contains('admin-sidebar-open'));
doc.getElementById('admin-sidebar-overlay').click();
check('overlay click closes the drawer',
  !doc.getElementById('admin-sidebar').classList.contains('open'));
const groupBtn = doc.querySelector('.admin-nav-group-btn');
groupBtn.click();
check('drawer group collapses and is remembered',
  doc.querySelector('.admin-nav-items').classList.contains('collapsed')
  && (dom.window.localStorage.getItem('goince-admin-nav') || '').includes('manage'));
dom.window.close();

// --- agent (no photo): initial avatar + Agent role + Go online ---
const agentHtml = ejs.render(headSrc, {
  title: 'Chat Settings', adminEmail: 'agent@goince.com', adminName: 'Rina',
  isOwner: false, currentAgent: {}, csrfToken: 'tok',
  presenceOnline: false, presenceOverride: 'away',
}, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
check('agent profile: initial avatar, Agent role, Go online, Settings breadcrumb',
  agentHtml.includes('>R<') && agentHtml.includes('>Agent<')
  && agentHtml.includes('Go online') && agentHtml.includes('aria-current="page">Chat Settings<'));

// --- login = admin login card, no menubar ---
const loginHtml = ejs.render(read('chat-service/views/login.ejs'),
  { error: '', csrfToken: 'tok', lockoutSeconds: 0 },
  { filename: path.join(root, 'chat-service/views/login.ejs') });
check('login: admin-login-box + shield + theme pill, no topbar/drawer',
  loginHtml.includes('admin-login-box') && loginHtml.includes('admin-login-shield')
  && loginHtml.includes('admin-login-theme-toggle')
  && loginHtml.includes('admin-login-body')
  && !loginHtml.includes('<header class="admin-topbar">')
  && !loginHtml.includes('id="admin-sidebar"'));

// --- chat features intact in the views ---
const conv = read('chat-service/views/conversation.ejs');
const tabs = read('chat-service/views/partials/view-tabs.ejs');
const settings = read('chat-service/views/settings.ejs');
check('features: join-gated composer + Now viewing still in thread',
  /join/i.test(conv) && conv.includes('Now viewing'));
check('features: Active/History primary tabs kept, filter chips row removed',
  tabs.includes('Active') && tabs.includes('History')
  && !tabs.includes('chat-secondary-tabs') && !tabs.includes('>My chats')
  && !tabs.includes('data-filter-tab="unjoined"') && !tabs.includes('data-filter-tab="unread"'));
check('features: settings one-section-at-a-time (hash) + caps + retention + auto-close kept, no tab pills',
  !settings.includes('data-settings-tab') && settings.includes('hashchange')
  && settings.includes('video_max_mb')
  && settings.includes('data-settings-panel="retention"')
  && settings.includes('data-settings-panel="inactivity"'));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
