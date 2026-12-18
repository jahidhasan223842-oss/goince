// Live-chat console simplification (feat/chat-console-simplify).
// Owner: too many unnecessary options — one option is enough but
// many exist; Settings not clear/professional. This suite proves:
//  - Settings shows only the 9 essential sections by default
//    (Live Chat & WhatsApp card first — fix/chat-onoff-whatsapp-card)
//    (General, Auto reply, Calls, Sounds, Branding, Security,
//    Agents, FAQ), each with a one-line description;
//  - everything else is under ONE collapsed "Advanced settings"
//    area (hidden, not deleted) that opens on tap, on a deep link
//    to an advanced section, and on a search match;
//  - duplicates are gone: no Chats dropdown (Inbox + Active/
//    History tabs is the one place), no Contacts/Add-ons Settings
//    sections (Contacts lives in Manage; Add-ons only repeated
//    other sections), no dashboard quick-action row, no duplicate
//    Status select / Clear links in the inbox filters, no
//    duplicate "Active chats" bell link;
//  - Manage shows 6 clear items, the rest under collapsed More,
//    and every feature page is still reachable from the menubar;
//  - every Settings panel still exists (features kept working),
//    partial-save field markers are untouched, defaults kept
//    (Departments off, auto-assign manual).
//
// Run:  node scripts/test-chat-console-simplify.js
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

const settings = read('chat-service/views/settings.ejs');
const head = read('chat-service/views/partials/head.ejs');
const dashboard = read('chat-service/views/dashboard.ejs');
const conversations = read('chat-service/views/conversations.ejs');

// ---------- Settings: essential visible, advanced collapsed ----------
const ESSENTIAL = ['live-chat-whatsapp', 'general', 'auto-reply', 'calls', 'sounds', 'branding', 'security', 'agents', 'faq'];
const ADVANCED = ['shortcuts', 'knowledge-base', 'tickets', 'departments', 'ban-list',
  'chat-widget', 'overview',
  'triggers', 'automations', 'channels', 'integrations', 'pipeline-booking', 'tabs',
  'privacy'];
const navOf = (key) => {
  const m = settings.match(new RegExp('<a class="chat-settings-nav-item"[^>]*data-settings-nav="' + key + '"[^>]*>.*?</a>'));
  return m ? m[0] : '';
};
check('settings: exactly the 9 essential sections are marked essential',
  ESSENTIAL.every((k) => navOf(k).includes('data-essential="1"'))
  && (settings.match(/data-essential="1"/g) || []).length === 9);
check('settings: essential order is Live Chat & WhatsApp/General/Auto reply/Calls/Sounds/Branding/Security/Agents/FAQ',
  ESSENTIAL.map((k) => settings.indexOf('data-settings-nav="' + k + '"'))
    .every((v, i, a) => i === 0 || v > a[i - 1]));
check('settings: every other section is advanced (14; widget+mail merged), none deleted',
  ADVANCED.every((k) => navOf(k).includes('data-advanced="1"'))
  && (settings.match(/data-settings-nav="/g) || []).length === 23);
check('settings: one collapsed Advanced area, closed by default',
  settings.includes('id="settings-advanced-toggle" aria-expanded="false" aria-controls="settings-advanced"')
  && settings.includes('<div class="chat-settings-advanced chat-settings-cards" id="settings-advanced" hidden>')
  && (settings.match(/settings-advanced-toggle/g) || []).length >= 2
  && settings.indexOf('id="settings-advanced"') > settings.indexOf('data-settings-nav="faq"'));
check('settings: no old group labels clutter (Everyday/Customers & team/Chat widget)',
  !settings.includes('data-settings-group-label')
  && !settings.includes('>Everyday<') && !settings.includes('Customers &amp; team'));
check('settings: each essential section has a clear title + one-line description',
  ESSENTIAL.every((k) => /<b>[^<]+<\/b><span class="desc">[^<]{10,80}<\/span>/.test(navOf(k))));
check('settings: Agents renamed from Property Members (clear name)',
  navOf('agents').includes('<b>Agents</b>') && !settings.includes('Property Members'));
check('settings: duplicate Contacts + Add-ons sections removed, old links handled',
  !settings.includes('data-settings-nav="contacts"')
  && !settings.includes('data-settings-nav="addons"')
  && !settings.includes('data-settings-panel="contacts"')
  && !settings.includes('data-settings-panel="addons"')
  && settings.includes("window.location.href = '/admin/contacts'")
  && settings.includes("'addons': 'auto-reply'"));
check('settings: all feature panels still present (hidden, not deleted)',
  ['messages', 'hours', 'inactivity', 'retention', 'email', 'delivery', 'auto-reply',
   'calls', 'sounds', 'branding', 'security', 'agents', 'faq', 'canned', 'knowledge-base',
   'tickets', 'departments', 'ban-list', 'widget', 'widget-appearance', 'features',
   'widget-behavior', 'widget-content', 'widget-profiles', 'overview', 'triggers', 'onoff',
   'automations', 'channels', 'integrations', 'pipeline-booking', 'tabs',
   'privacy']
    .every((p) => settings.includes('data-settings-panel="' + p + '"')));
check('settings: partial-save markers untouched (one form saves only its fields)',
  ['privacy_present', 'mail_notifications_present',
   'auto_assign_present', 'roundup_present']
    .every((f) => settings.includes('name="' + f + '"')));
check('settings: defaults kept (Departments off, auto-assign manual)',
  settings.includes('Optional. Off by default')
  && settings.includes('<option value="manual"'));
check('settings: advanced toggle usable by agents too (read-only exempt)',
  settings.includes("el.id === 'settings-advanced-toggle'"));

// ---------- Settings behaviour in a DOM (real nav + real script) ----------
const navHtml = settings.slice(settings.indexOf('<div class="chat-settings-back"'),
  settings.indexOf('</nav>') + '</nav>'.length);
const panelNames = [...settings.matchAll(/data-settings-panel="([^"]+)"/g)].map((m) => m[1]);
const panelsHtml = [...new Set(panelNames)]
  .map((p) => '<section data-settings-panel="' + p + '">panel ' + p + '</section>').join('');
const scriptMatch = settings.match(/<script>\n  \/\/ Settings navigation[\s\S]*?<\/script>/);
check('settings: navigation script found for DOM drive', !!scriptMatch);
function settingsDom(hash) {
  return new JSDOM('<!DOCTYPE html><body><div class="chat-settings">' + navHtml + panelsHtml
    + '<div class="chat-settings-savebar"></div></div>' + (scriptMatch ? scriptMatch[0] : '')
    + '</body>', { url: 'https://expert.goince.com/admin/settings' + (hash || ''), runScripts: 'dangerously' });
}
{
  const dom = settingsDom('');
  const d = dom.window.document;
  check('dom: card grid landing — advanced collapsed, no section open, no back bar',
    d.getElementById('settings-advanced').hidden === true
    && d.getElementById('settings-advanced-toggle').getAttribute('aria-expanded') === 'false'
    && d.querySelector('.chat-settings').classList.contains('settings-grid-mode')
    && d.querySelector('[data-settings-panel="messages"]').hidden === true
    && d.querySelector('[data-settings-panel="channels"]').hidden === true
    && d.getElementById('settings-back').hidden === true
    && d.querySelectorAll('#settings-essential-cards [data-essential="1"]').length === 9);
  d.getElementById('settings-advanced-toggle').click();
  check('dom: tapping Advanced settings opens it',
    d.getElementById('settings-advanced').hidden === false
    && d.getElementById('settings-advanced-toggle').getAttribute('aria-expanded') === 'true');
  d.getElementById('settings-advanced-toggle').click();
  check('dom: tapping again collapses it',
    d.getElementById('settings-advanced').hidden === true);
  const search = d.getElementById('settings-search');
  search.value = 'channels';
  search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  check('dom: searching an advanced section reveals it',
    d.getElementById('settings-advanced').hidden === false
    && d.querySelector('[data-settings-nav="channels"]').hidden === false
    && d.querySelector('[data-settings-nav="general"]').hidden === true);
  search.value = '';
  search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  check('dom: clearing search restores collapsed advanced + all essential',
    d.getElementById('settings-advanced').hidden === true
    && d.querySelector('[data-settings-nav="general"]').hidden === false);
}
{
  const dom = settingsDom('#channels');
  const d = dom.window.document;
  check('dom: deep link to advanced section opens section view + back link',
    d.querySelector('.chat-settings').classList.contains('settings-section-mode')
    && d.querySelector('[data-settings-panel="channels"]').hidden === false
    && d.querySelector('[data-settings-nav="channels"]').classList.contains('is-active')
    && d.getElementById('settings-back').hidden === false
    && d.getElementById('settings-current-title').textContent === 'Channels');
  const dom2 = settingsDom('#faq');
  check('dom: card click target (FAQ) opens only FAQ with back link',
    dom2.window.document.querySelector('[data-settings-panel="faq"]').hidden === false
    && dom2.window.document.querySelector('[data-settings-panel="messages"]').hidden === true
    && dom2.window.document.getElementById('settings-back').hidden === false
    && dom2.window.document.getElementById('settings-current-title').textContent === 'FAQ');
  const dom3 = settingsDom('#all');
  check('dom: back-to-grid (#all) shows cards, hides sections + back bar',
    dom3.window.document.querySelector('.chat-settings').classList.contains('settings-grid-mode')
    && dom3.window.document.querySelector('[data-settings-panel="faq"]').hidden === true
    && dom3.window.document.getElementById('settings-back').hidden === true);
}

// ---------- Menubar: Inbox / Manage / Settings, Manage small ----------
const shell = ejs.render(head, {
  title: 'Inbox', adminEmail: 'owner@goince.com', adminName: 'Jahid',
  isOwner: true, csrfToken: 'tok', presenceOnline: true, unreadCount: 2,
}, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
const topnav = shell.slice(shell.indexOf('<nav class="admin-topnav"'),
  shell.indexOf('<div class="admin-topbar-right">'));
check('menubar: only Inbox + Manage dropdown + Settings on the bar',
  (topnav.match(/data-topnav-btn/g) || []).length === 1
  && topnav.includes('>🏠 Inbox</a>') && topnav.includes('>Manage ')
  && topnav.includes('>Settings</a>') && !topnav.includes('>Chats '));
check('menubar: no duplicate Chats links (Active/History/Waiting live in Inbox)',
  !topnav.includes('Active chats') && !topnav.includes('Waiting to join')
  && !shell.includes('href="/admin?status=closed"'));
const manageMenu = topnav.slice(topnav.indexOf('admin-topnav-menu'));
const moreAt = manageMenu.indexOf('admin-manage-more');
const primaryMenu = manageMenu.slice(0, moreAt);
check('manage: 6 clear items visible (Dashboard/Tickets/Calls/Agent chat/Contacts/Reports)',
  ['/admin/dashboard', '/admin/tickets', '/admin/calls', '/admin/agent-chat',
   '/admin/contacts', '/admin/reports']
    .every((h) => primaryMenu.includes('href="' + h + '"'))
  && (primaryMenu.match(/admin-topnav-menu-link/g) || []).length === 6);
check('manage: rest under one collapsed More, all still reachable',
  manageMenu.includes('<details class="admin-manage-more">')
  && ['/admin/visitors', '/admin/leads', '/admin/pipeline', '/admin/activities',
      '/admin/bookings', '/admin/feedback', '/admin/multi', '/admin/search']
    .every((h) => new RegExp('href="' + h + '"[^>]*data-manage-more-link').test(manageMenu.slice(moreAt))));
check('manage: no Work/Customers/Grow/Insights subhead clutter',
  !shell.includes('admin-topnav-subhead">') && !shell.includes('admin-nav-subhead">'));
check('bell: only actionable Waiting + Unread (no duplicate Active chats)',
  shell.includes('Waiting to join') && shell.includes('>Unread')
  && !shell.includes('<strong>Active chats</strong>'));
{
  const statsShell = ejs.render(head, {
    title: 'Visitors', adminEmail: 'owner@goince.com', isOwner: true,
    csrfToken: 'tok', presenceOnline: true,
  }, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
  check('manage: More auto-opens on a More page (Visitors), Manage highlighted',
    statsShell.includes('<details class="admin-manage-more" open>')
    && statsShell.includes('admin-topnav-btn is-active'));
}

// ---------- Dashboard + Inbox duplicates ----------
check('dashboard: quick-action duplicate row removed',
  !dashboard.includes('dash-quick') && !dashboard.includes('qa-inbox'));
check('dashboard: one inbox link only (waiting panel), agents link goes to Agents',
  (dashboard.match(/href="\/admin"/g) || []).length === 2 // attention unread + waiting panel
  && dashboard.includes('href="/admin/settings#agents"'));
check('inbox: no duplicate Status select (Active/History tabs are the one place)',
  !conversations.includes('<select name="status">')
  && conversations.includes('<input type="hidden" name="status" value="<%= filter.status %>">'));
check('inbox: one Clear only (filter summary), no Clear all duplicate',
  !conversations.includes('Clear all'));

// ---------- Premium look kept, both themes, mobile ----------
check('look: Midnight Neon gradient + advanced/more styles use theme vars',
  head.includes('--mn-grad: linear-gradient(90deg, #0e7490, #6d28d9, #be185d)')
  && head.includes('.chat-settings-advanced-toggle {')
  && head.includes('.chat-settings-advanced[hidden] { display: none; }')
  && head.includes('.admin-manage-more > summary {')
  && head.includes('@media (max-width: 860px)'));
check('look: no dead dash-quick CSS left',
  !head.includes('dash-quick'));
check('card grid: cards + back bar + section mode CSS, mobile 2-col',
  head.includes('.chat-settings-cards {')
  && head.includes('.chat-settings.settings-section-mode > .chat-settings-nav { display: none; }')
  && head.includes('.chat-settings-back {')
  && settings.includes('href="/admin/settings#all">&larr; All settings</a>')
  && settings.includes('id="settings-essential-cards"'));


// ---------- Customer widget click audit ----------
// Every header/composer/home button has exactly one handler doing
// exactly its own job; the fixes below pin no-double-action and
// no-wrong-panel behaviour found in the audit.
const widget = read('public/js/live-chat.js');
const widgetHtml = read('views/partials/live-chat-widget.ejs');
const once = (needle) => widget.split(needle).length - 1 === 1;
check('widget: minimize only minimizes, toggle only toggles, end chat confirms once',
  once("closeBtn.addEventListener('click', function () { setOpen(false); })")
  && once("toggle.addEventListener('click'")
  && once("endChatBtn.addEventListener('click', endChat)")
  && widget.includes("window.confirm(t('closeConfirm'))"));
check('widget: call/video buttons start exactly one call kind each',
  once("if (voice) voice.addEventListener('click'")
  && once("if (video) video.addEventListener('click'")
  && widget.includes("startCall('voice')") && widget.includes("startCall('video')")
  && widget.includes("if (callState.phase !== 'idle') return;"));
check('widget: bell only asks notification permission (no panel, no send)',
  once("notifyBtn.addEventListener('click'")
  && widget.includes('Notification.requestPermission()'));
check('widget: attach opens picker only; mic toggles recording; send submits form once',
  once("attachBtn.addEventListener('click', function () { attachInput.click(); })")
  && once("micBtn.addEventListener('click'")
  && once("form.addEventListener('submit'"));
check('widget: emoji pick closes menu + aria-expanded reset (pick and Escape)',
  widget.split("setAttribute('aria-expanded', 'false')").length - 1 >= 3);
check('widget: one form at a time — order/callback/buy never stack',
  widget.includes('function hideOtherWidgetForms(exceptId)')
  && widget.includes("hideOtherWidgetForms('glc-order-form')")
  && widget.includes("hideOtherWidgetForms('glc-callback')")
  && widget.includes("hideOtherWidgetForms('glc-buy-form')"));
check('widget: FAQ tap does not accumulate Talk buttons',
  widget.includes("box.querySelectorAll('.glc-talk-btn')"));
check('widget: previous closed chat tap shows closed notice (not silent wrong thread)',
  widget.includes("if (c.status === 'closed') {\n              showNotice(t('closedTitle')"));
check('widget: callback validates mobile before any request',
  widget.includes("if (!/^01[3-9][0-9]{8}$/.test(phoneDigits)) {\n      showNotice(t('invalidPhone'));"));
check('widget: human-support double tap = one request (in-flight guard)',
  widget.includes('if (humanRequesting || humanRequested) return;'));
check('widget: chip double-tap sends once (1.5s same-chip guard, both chip sets)',
  widget.includes('function sendChip(chipText)')
  && (widget.match(/sendChip\(/g) || []).length === 3);
check('widget: pre-chat save/skip, start, start-new each wired once',
  once("saveBtn.addEventListener('click', function () { dismissProfile(true); })")
  && once("skipBtn.addEventListener('click', function () { dismissProfile(false); })")
  && once("startNewBtn.addEventListener('click', startNewChat)"));
check('widget: header buttons present once in markup (call/video/bell/end/minimize)',
  ['glc-call-voice', 'glc-call-video', 'glc-notify-btn', 'glc-end-chat', 'glc-close']
    .every((id) => widgetHtml.split('id="' + id + '"').length - 1 === 1));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
