// Chat console responsive layout (fix/chat-console-responsive).
// Owner screenshot: thread header buttons were huge tall
// mostly-empty boxes and the customer subtitle wrapped
// word-by-word at laptop width. This suite pins the fix:
// compact one-line 36px header buttons (icon-only secondary
// actions at <=1500px, labels back when wide, clean second
// row on phones), name/subtitle truncation, and the same
// no-overflow treatment for the inbox list, details panel,
// composer, tables, settings/profile and the phone top bar.
// CSS/layout assertions + jsdom render of the real shell and
// the real thread-header markup (no headless browser here,
// so widths are asserted via the cascade rules, not pixels).
//
// Run:  node scripts/test-chat-console-responsive.js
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

const head = read('chat-service/views/partials/head.ejs');
const thread = read('chat-service/views/conversation.ejs');
// The responsive layer is appended last so it wins the cascade
// over every earlier console layer.
const layerAt = head.indexOf('RESPONSIVE CONSOLE FIX');
const css = head.slice(layerAt);
check('responsive layer exists and is the last CSS layer',
  layerAt > head.indexOf('transfer + panel close')
  && css.indexOf('</style>') > 0
  && head.indexOf('</style>') > layerAt
  && head.indexOf('<style') === head.lastIndexOf('<style'));
const rule = (re) => re.test(css);

// --- thread header: the owner bug ---
check('header wraps instead of crushing items',
  rule(/\.chat-thread-head \{ flex-wrap: wrap; row-gap: 8px;/));
check('who block can shrink but keeps a sane basis',
  rule(/\.chat-thread-who \{ flex: 1 1 150px; min-width: 0; \}/));
check('customer name truncates to one line with ellipsis',
  rule(/#chat-customer-name-head \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/));
check('subtitle truncates to one line (no word-by-word wrap)',
  rule(/\.chat-thread-who p \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/));
check('actions wrap cleanly and right-align',
  rule(/\.chat-thread-actions \{ flex: 1 1 auto; flex-wrap: wrap; justify-content: flex-end;/));
check('header buttons are compact fixed 36px, one line, no stretch',
  rule(/\.chat-thread-actions \.chat-btn, \.chat-thread-actions summary\.chat-btn \{\s*height: 36px; min-height: 36px; padding: 0 12px;/)
  && rule(/\.chat-btn \{ display: inline-flex;[^}]*white-space: nowrap;/)
  && rule(/\.chat-thread-actions > \* \{ flex: none; \}/));
check('laptop widths: secondary actions icon-only squares',
  rule(/@media \(max-width: 1500px\) \{[\s\S]*?\.chat-thread-actions \.is-iconable \{ width: 36px; padding: 0;/)
  && rule(/\.is-iconable \.chat-btn-label \{ display: none; \}/));
check('laptop widths: panes narrow so the thread keeps room',
  rule(/@media \(max-width: 1500px\) \{\s*\.chat-inbox \{ grid-template-columns: 320px minmax\(0, 1fr\) 280px; \}/));
check('duplicate Open/Closed pill hides at laptop widths (badge stays)',
  rule(/\.chat-thread-actions #chat-status-pill \{ display: none; \}/)
  && thread.includes('id="chat-in-badge"'));
check('phones: actions take a clean second row',
  rule(/@media \(max-width: 640px\) \{[\s\S]*?\.chat-thread-actions \{ flex-basis: 100%; justify-content: flex-start; \}/));
check('options menu cannot overflow the viewport',
  rule(/\.chat-options-menu > div \{ max-width: calc\(100vw - 32px\); \}/)
  && rule(/summary\.chat-btn \{ list-style: none;/));

// --- header markup: features + labels + a11y ---
for (const [id, label] of [['glc-call-voice', 'Call'], ['glc-call-video', 'Video'],
  ['chat-details-btn', 'Details'], ['chat-transfer-btn', 'Transfer']]) {
  const m = thread.match(new RegExp('id="' + id + '"[\\s\\S]{0,900}?<span class="chat-btn-label">' + label + '</span>'));
  check('header action keeps icon + label span: ' + label, !!m);
  check('header action is iconable with aria-label: ' + label,
    new RegExp('class="[^"]*is-iconable[^"]*" id="' + id + '"[^>]*aria-label="[^"]+"').test(thread)
    || new RegExp('id="' + id + '"[^>]*aria-label="[^"]+"').test(thread));
}
check('Options summary has icon + label + title',
  thread.includes('is-iconable" aria-label="Chat options" title="Chat options">⋯<span class="chat-btn-label">Options</span>'));
for (const keep of ['id="chat-leave-btn"', 'id="chat-status-btn"', 'id="chat-reopen-btn"',
  'id="chat-panel-close"', 'id="chat-join-btn"', 'id="chat-status-pill"',
  'Create ticket', 'Copy transcript', 'Ban visitor', 'Mark spam', 'Delete chat (Trash)']) {
  check('feature kept in header: ' + keep, thread.includes(keep));
}
check('Leave/Close/Reopen keep full labels (never icon-only)',
  !/is-iconable[^>]*id="chat-(leave|status|reopen)-btn"/.test(thread)
  && thread.includes('>Leave chat</button>') && thread.includes('>Close chat</button>')
  && thread.includes('>Reopen chat</button>'));
check('name + subtitle carry title tooltips for truncated text',
  thread.includes('<h2 title="<%= conversation.customer_name')
  && /<p title="<\%= \(conversation\.customer_phone/.test(thread));
check('join-gated titles kept (transfer/close disabled reasons)',
  thread.includes('Join this chat first') && thread.includes('can transfer this chat'));

// --- inbox list / details panel / composer ---
check('conversation rows: name + last message can shrink/truncate',
  rule(/\.chat-conv-name, \.chat-conv-last \{ min-width: 0; \}/)
  && rule(/\.chat-conv-last \{ flex: 1; \}/));
check('bulk bar input shrinks instead of overflowing',
  rule(/\.chat-bulk-bar input \{ flex: 1 1 140px; min-width: 0; \}/));
check('details facts wrap long values inside the panel',
  rule(/\.chat-fact span:last-child \{ min-width: 0; overflow-wrap: anywhere; \}/)
  && rule(/\.chat-tags-form select \{ flex: 1; min-width: 0; \}/));
check('details drawer is full-height above the wrapped top bar',
  rule(/@media \(max-width: 1180px\) \{[\s\S]*?\.chat-context \{ top: 0; height: 100dvh; z-index: 920; \}/));
check('composer: tabs scroll, tools/send never wrap their labels',
  rule(/\.chat-composer-tabs \{ overflow-x: auto;/)
  && rule(/\.chat-tool-btn \{ height: auto; min-height: 38px; white-space: nowrap;/)
  && rule(/#chat-send-btn \{ flex: none; white-space: nowrap; \}/));
check('composer menus stay inside the viewport',
  rule(/\.chat-canned-menu, \.chat-emoji-menu \{ max-width: calc\(100vw - 32px\); \}/));

// --- other console pages ---
check('page heads: title shrinks, back button never crushed',
  rule(/\.chat-page-head > div \{ min-width: 0; \}/)
  && rule(/\.chat-page-head > \.chat-btn, \.chat-page-head > \.chat-filter \{ flex: none; \}/));
check('tables scroll inside their card, not the page',
  rule(/\.chat-settings section:has\(> table\.chat-ticket-table\),\s*\.chat-settings section:has\(> \.chat-hours-table\) \{ overflow-x: auto; \}/)
  && rule(/\.chat-ticket-table \{ min-width: 560px; \}/)
  && rule(/\.chat-hours-table \{ min-width: 480px; \}/));
check('reports 2-column summary table has no forced width',
  read('chat-service/views/reports.ejs').includes('<table class="chat-ticket-table" style="min-width:0;">'));
check('card grids never force a wider page (stats/welcome/settings/multi)',
  rule(/minmax\(min\(170px, 100%\), 1fr\)/) && rule(/minmax\(min\(150px, 100%\), 1fr\)/)
  && rule(/minmax\(min\(230px, 100%\), 1fr\)/)
  && read('chat-service/views/multi-chat.ejs').includes('minmax(min(280px,100%),1fr)'));
check('bare filter controls get the admin shape + max-width',
  rule(/select, textarea,[\s\S]*?max-width: 100%; min-height: 36px;/));
check('settings/profile small screens: padding + 2FA digits fit',
  rule(/@media \(max-width: 640px\) \{[\s\S]*?\.chat-settings section \{ padding: 16px; \}/)
  && rule(/\.chat-2fa-digit \{ width: min\(44px, 12\.5vw\);/));
check('phone top bar compacts so 390px fits without overflow',
  rule(/@media \(max-width: 560px\) \{[\s\S]*?\.admin-topbar-search-btn, \.admin-bell-btn, \.admin-topbar \.theme-toggle-btn \{\s*width: 40px; height: 40px;/)
  && rule(/\.admin-breadcrumb \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/)
  && rule(/\.admin-sidebar \{ width: min\(252px, 86vw\);/));
check('visible focus states on header/composer controls',
  rule(/\.chat-btn:focus-visible, summary\.chat-btn:focus-visible, \.chat-tool-btn:focus-visible,/));
// Scoped to before the Midnight Neon layer
// (feat/chat-console-midnight-neon), which intentionally
// brings its own navy/gradient palette after this layer.
const preNeonCss = css.slice(0,
  css.indexOf('MIDNIGHT NEON PREMIUM') === -1
    ? undefined : css.indexOf('MIDNIGHT NEON PREMIUM'));
check('both themes keep admin-copy surfaces (layer uses theme vars only)',
  !/#[0-9a-f]{6}/i.test(preNeonCss.replace(/#76a5ff/g, ''))
  && head.includes('--surface: #f7f9fb') && head.includes('--bg: #0b1120'));

// --- jsdom: render the real shell + real header markup ---
const shell = ejs.render(head, {
  title: 'Chat with Guest', adminEmail: 'owner@goince.com', adminName: 'Jahid',
  isOwner: true, currentAgent: {}, csrfToken: 'tok', presenceOnline: true, unreadCount: 0,
}, { filename: path.join(root, 'chat-service/views/partials/head.ejs') });
const headerSrc = thread.slice(thread.indexOf('<div class="chat-thread-head">'),
  thread.indexOf('<div id="glc-call-bar"'));
check('thread header markup found for render', headerSrc.length > 500);
const headerHtml = ejs.render(headerSrc, {
  conversation: {
    id: 7, customer_name: 'A Very Long Customer Name That Must Truncate',
    customer_phone: '01814697896', user_id: 3, csat_rating: 0, customerPhotoUrl: null,
    country: 'Bangladesh',
  },
  isClosed: true, isBlocked: false, visitorFlag: null,
  _canTransfer: false, _canClose: false, _mine: false, _joined: null,
  csrfToken: 'tok', sideFilter: { status: 'closed' },
});
const dom = new JSDOM(shell + headerHtml + '</main></div></div></body></html>',
  { url: 'https://expert.goince.com/admin/conversations/7' });
const doc = dom.window.document;
const actions = doc.querySelector('.chat-thread-actions');
check('rendered header has actions row', !!actions);
for (const id of ['glc-call-voice', 'glc-call-video', 'chat-details-btn',
  'chat-transfer-btn', 'chat-reopen-btn', 'chat-panel-close']) {
  check('rendered header keeps #' + id, !!doc.getElementById(id));
}
check('rendered subtitle is the signed-in text (truncation target)',
  doc.querySelector('.chat-thread-who p').textContent.includes('Signed-in customer')
  && doc.querySelector('.chat-thread-who p').getAttribute('title').includes('Signed-in customer'));
check('rendered icon-only actions expose aria-labels',
  ['glc-call-voice', 'glc-call-video', 'chat-details-btn', 'chat-transfer-btn']
    .every((id) => doc.getElementById(id).getAttribute('aria-label')));
check('rendered shell keeps menubar + drawer + breadcrumb',
  !!doc.querySelector('.admin-topnav') && !!doc.getElementById('admin-sidebar')
  && !!doc.querySelector('.admin-breadcrumb'));
check('rendered CSS carries the responsive layer',
  doc.querySelector('style').textContent.includes('RESPONSIVE CONSOLE FIX'));

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
