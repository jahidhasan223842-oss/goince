// Live-chat console auto-select / active-state fixes
// (fix/chat-activestate).
//
// Owner screenshot (2026-12-15): the menubar highlighted "Inbox"
// AND "Chats ▾" at once, and the Inbox view tab "Spam" appeared
// selected over an empty list while "Active 2" existed.
//
// Root causes pinned here:
//  1. head.ejs defaulted every unmapped page title to the 'Chats'
//     section, so Inbox (its own top-level item) also lit the
//     Chats dropdown parent. Now titles map explicitly and exactly
//     one top-level item highlights per page; a dropdown parent
//     lights only when one of its child pages is current.
//  2. Marking a chat spam / moving it to trash redirected onto
//     ?view=spam / ?view=trash — a view the owner never picked,
//     empty whenever the chat was closed (status defaults to
//     Active). Actions now return to the default Chats inbox;
//     only an explicit ?view= selects All/Trash/Spam, and nothing
//     remembers a view across landings.
//  3. Similar spots swept: Settings left nav (Widget behaviour
//     link pointed at #auto-reply, so it could never become the
//     active section), composer Guide tab double-selecting next
//     to Message/Whisper, custom tabs with no selected state,
//     visitor tabs selected invisibly, theme toggle with no
//     aria-pressed, Reports preset / Pipeline stage selects
//     showing one value while another was applied, inbox Clear
//     keeping a Spam view, pagination/search dropping the view.
//
// Run:  NODE_PATH=~/workspace/.tmp-chat-agents/node_modules \
//         node scripts/test-chat-activestate.js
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
const serverSrc = read('chat-service/server.js');
const conversationsSrc = read('chat-service/views/conversations.ejs');
const conversationSrc = read('chat-service/views/conversation.ejs');
const settingsSrc = read('chat-service/views/settings.ejs');

function renderHead(title) {
  return ejs.render(headSrc, {
    title, adminEmail: 'owner@goince.com', adminName: 'Jahid',
    isOwner: true, currentAgent: {}, csrfToken: 'tok',
    presenceOnline: true, unreadCount: 0,
  }, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
}
// Top-level menubar highlights: Inbox / Chats / Manage / Settings
// items plus the profile pill (the Profile page's highlight).
function topHighlights(html) {
  const nav = html.slice(html.indexOf('<nav class="admin-topnav"'),
    html.indexOf('<div class="admin-topbar-right">'));
  const lit = [];
  if (/class="admin-topnav-link is-active"[^>]*>🏠 Inbox/.test(nav)) lit.push('Inbox');
  if (/class="admin-topnav-btn is-active"[^>]*>Chats/.test(nav)) lit.push('Chats');
  if (/class="admin-topnav-btn is-active"[^>]*>Manage/.test(nav)) lit.push('Manage');
  if (/class="admin-topnav-link is-active"[^>]*>Settings/.test(nav)) lit.push('Settings');
  if (/class="admin-user-btn is-active"/.test(html)) lit.push('Profile');
  return lit;
}
function expectOne(title, want) {
  const lit = topHighlights(renderHead(title));
  check(`menubar: "${title}" highlights exactly ${want}`,
    lit.length === 1 && lit[0] === want, 'lit=' + lit.join(','));
}

// --- 1. exactly one menubar highlight per representative page ---
expectOne('Inbox', 'Inbox'); // NOT Chats too (owner screenshot)
expectOne('Chat with Guest', 'Inbox'); // thread belongs to Inbox (no Chats dropdown)
expectOne('Multi-chat', 'Manage'); // under Manage > More
expectOne('Dashboard', 'Manage');
expectOne('Tickets', 'Manage'); // a Manage child
expectOne('Ticket #7', 'Manage');
expectOne('Contacts', 'Manage');
expectOne('Contact', 'Manage');
expectOne('Visitors', 'Manage');
expectOne('Pipeline', 'Manage');
expectOne('Activities', 'Manage'); // Tasks
expectOne('Bookings', 'Manage');
expectOne('Feedback', 'Manage');
expectOne('Reports', 'Manage');
expectOne('Leads', 'Manage');
expectOne('Agent chat', 'Manage');
expectOne('Agent group chats', 'Manage');
expectOne('Chat Stats', 'Manage'); // Stats
expectOne('Search', 'Manage'); // under Manage > More
expectOne('Chat Settings', 'Settings'); // incl. Agents/Saved replies/FAQ anchors
expectOne('My Profile', 'Profile');
for (const title of ['Keyboard shortcuts', 'Accept invite']) {
  const lit = topHighlights(renderHead(title));
  check(`menubar: "${title}" (no menubar item) highlights nothing`,
    lit.length === 0, 'lit=' + lit.join(','));
}
// Dropdown parent only when a child is current: on Inbox the Chats
// button must not be lit, and no Chats child link is current.
{
  const html = renderHead('Inbox');
  check('menubar: Inbox page leaves Manage parent + children unlit',
    !/class="admin-topnav-btn is-active"[^>]*>Chats/.test(html)
    && !/admin-topnav-menu-link is-active/.test(html));
  const dash = renderHead('Dashboard');
  check('menubar: Dashboard lights Manage parent and its child link',
    /class="admin-topnav-btn is-active"[^>]*>Manage/.test(dash)
    && /href="\/admin\/dashboard" class="admin-topnav-menu-link is-active" aria-current="page"/.test(dash));
  const tick = renderHead('Ticket #7');
  check('menubar: a ticket lights Manage + the Tickets child link',
    /href="\/admin\/tickets" class="admin-topnav-menu-link is-active" aria-current="page"/.test(tick));
  const set = renderHead('Chat Settings');
  check('menubar: Settings page does not also light Agents/Saved/FAQ children',
    !/admin-topnav-menu-link is-active/.test(set)
    && /href="\/admin\/settings" aria-current="page">⚙️ Chat Settings/.test(set));
  const side = renderHead('Visitors');
  check('sidebar: current Manage child carries aria-current (drawer)',
    /href="\/admin\/visitors" data-manage-more-link aria-current="page">👀 Visitors/.test(side)
    && (side.match(/aria-current="page"/g) || []).length >= 2);
  const crumb = renderHead('Search');
  check('breadcrumb: sectionless page has no empty middle crumb',
    crumb.includes('Live Chat</a><span aria-hidden="true"> / </span><span aria-current="page">Search</span>'));
}

// --- 2. Inbox default view = Chats, explicit view honoured ---
function renderInbox(view) {
  const filter = {
    status: 'open', view, unreadOnly: false, assign: 'all', q: '',
    agentName: '', rating: '', tag: '', minMessages: null,
    from: '', to: '', sort: 'updated', departmentId: null,
  };
  return ejs.render(conversationsSrc, {
    filter, conversations: [], openCount: 2, unreadCount: 0,
    totalCount: 2, closedCount: 0, mineCount: 0, unjoinedCount: 0,
    page: 1, pageCount: 1, filteredCount: 0,
    adminEmail: 'owner@goince.com', adminName: 'Jahid', isOwner: true,
    currentAgent: {}, csrfToken: 'tok', presenceOnline: true,
  }, { filename: path.join(root, 'chat-service/views/conversations.ejs') });
}
function currentView(html) {
  const m = html.match(/href="\/admin\?view=(\w+)" aria-current="page"/);
  return m ? m[1] : null;
}
check('inbox: no view param renders Chats selected',
  currentView(renderInbox('chats')) === 'chats');
check('inbox: missing view value still renders Chats selected',
  currentView(renderInbox(undefined)) === 'chats');
check('inbox: explicit ?view=spam renders Spam selected',
  currentView(renderInbox('spam')) === 'spam');
check('inbox: explicit ?view=trash renders Trash selected',
  currentView(renderInbox('trash')) === 'trash');
{
  const html = renderInbox('chats');
  const rowStart = html.indexOf('<nav class="chat-view-row"');
  const row = html.slice(rowStart, html.indexOf('</nav>', rowStart));
  check('inbox: exactly one view tab carries aria-current',
    (row.match(/aria-current="page"/g) || []).length === 1);
  check('inbox: Active tab selected by default alongside Chats view',
    /data-filter-tab="open" class="chat-primary-tab is-context" aria-current="true"/.test(html));
}
check('server: /admin view defaults to chats, explicit view honoured',
  (serverSrc.match(/view: \['all', 'chats', 'trash', 'spam'\]\.includes\(req\.query\.view\) \? req\.query\.view : 'chats'/g) || []).length === 2);
check('server: no remembered inbox view (no cookie/session/localStorage view)',
  !/localStorage\.(get|set)Item\([^)]*view/i.test(conversationsSrc)
  && !/req\.session\.\w*[Vv]iew/.test(serverSrc)
  && !/res\.cookie\([^)]*view/i.test(serverSrc));
check('server: spam/trash actions return to default Chats inbox, not the Spam/Trash view',
  !serverSrc.includes("res.redirect('/admin?view=spam')")
  && !serverSrc.includes("res.redirect('/admin?view=trash')"));
check('inbox: one Clear resets to the default Chats inbox (no Clear all duplicate)',
  !conversationsSrc.includes('Clear all')
  && conversationsSrc.includes('href="/admin">Clear</a>')
  && !conversationsSrc.includes('href="/admin?view=<%= filter.view'));
check('inbox: pagination and search keep an explicit view',
  conversationsSrc.includes("filter.view !== 'chats' ? '&view=' + filter.view")
  && conversationsSrc.includes('<input type="hidden" name="view" value="<%= filter.view %>">'));

// --- 3. similar auto-select spots ---
{
  // Settings left nav: every item's hash must be its own section,
  // or clicking it activates a different section than the one
  // clicked (Widget behaviour pointed at #auto-reply).
  const items = [...settingsSrc.matchAll(/href="\/admin\/settings#([^"]+)" data-(?:essential|advanced)="1" data-settings-nav="([^"]+)"/g)];
  check('settings nav: every item hash matches its section key',
    items.length === 26 && items.every((m) => m[1] === m[2]),
    items.filter((m) => m[1] !== m[2]).map((m) => m[1] + '->' + m[2]).join(','));
  check('settings nav: activate() marks exactly one item active',
    settingsSrc.includes("item.classList.toggle('is-active', active)"));
}
check('composer: Guide tab deselects Message/Whisper, closing restores mode tab',
  conversationSrc.includes("if (tabMessage) tabMessage.setAttribute('aria-selected', 'false');")
  && conversationSrc.includes('setComposerMode(composerMode);'));
check('custom tabs: buttons carry aria-selected and toggle single-selected',
  conversationSrc.includes('data-custom-tab="<%= tab.id %>" role="tab" aria-selected="false"')
  && conversationSrc.includes("b.setAttribute('aria-selected', b === btn ? 'true' : 'false')"));
check('visitor/custom tabs: selected state is visible in both themes',
  headSrc.includes('button[data-visitor-tab][aria-selected="true"]')
  && headSrc.includes('html[data-theme="dark"] button[data-visitor-tab][aria-selected="true"]'));
check('reports: preset normalised so select matches computed range',
  serverSrc.includes("['today', '7d', '30d', '90d', 'custom'].includes(req.query.preset)"));
check('pipeline: stage normalised so select matches applied filter',
  serverSrc.includes('(cfg.dealStages || []).includes(req.query.stage)'));
check('dashboard/stats range tabs: server-normalised single aria-current',
  serverSrc.includes("const days = req.query.days === '30' ? 30 : 7;")
  && serverSrc.includes("const days = req.query.days === '7' ? 7 : req.query.days === '14' ? 14 : 30;"));

// Theme toggle pressed state follows the actual theme in a DOM.
{
  const html = renderHead('Inbox') + '<p>x</p></main></div></div></body></html>';
  const dom = new JSDOM(html, {
    url: 'https://expert.goince.com/admin',
    runScripts: 'dangerously', pretendToBeVisual: true,
  });
  const btn = dom.window.document.getElementById('chat-theme-toggle');
  check('theme: light mode toggle aria-pressed=false',
    dom.window.document.documentElement.getAttribute('data-theme') === 'light'
    && btn.getAttribute('aria-pressed') === 'false');
  dom.window.toggleGoinceTheme();
  check('theme: dark mode toggle aria-pressed=true',
    dom.window.document.documentElement.getAttribute('data-theme') === 'dark'
    && btn.getAttribute('aria-pressed') === 'true');
  dom.window.toggleGoinceTheme();
  check('theme: back to light aria-pressed=false',
    btn.getAttribute('aria-pressed') === 'false');
  dom.window.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
